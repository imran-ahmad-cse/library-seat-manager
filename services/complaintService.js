'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const notifications = require('./notificationService');
const audit = require('./auditService');

const CATEGORIES = { ac: 'AC / ventilation', cleanliness: 'Cleanliness', noise: 'Noise', furniture: 'Seat / furniture', wifi: 'Wi-Fi / power', staff: 'Staff behaviour', fees: 'Fees / billing', safety: 'Safety', other: 'Other' };
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const STATUSES = ['open', 'assigned', 'in_progress', 'resolved', 'closed', 'reopened'];
const OPEN = ['open', 'assigned', 'in_progress', 'reopened'];

async function slaHours(priority) { const S = await settingsService.getSettings(); return S[`sla_${priority}`]; }

async function findSimilar(category, seatId, zoneId) {
  const [row] = await db.query(
    `SELECT id, title, (SELECT COUNT(*) FROM complaint_votes v WHERE v.complaint_id = c.id) AS votes FROM complaints c
      WHERE c.is_deleted = 0 AND c.category = ? AND c.status IN ('open','assigned','in_progress','reopened')
        AND ((? IS NOT NULL AND c.seat_id = ?) OR (? IS NOT NULL AND c.zone_id = ?)) ORDER BY c.id DESC LIMIT 1`,
    [category, seatId, seatId, zoneId, zoneId]);
  return row || null;
}

async function resolveSeat(seatRef) {
  if (!seatRef) return { seatId: null, zoneId: null };
  const [s] = await db.query('SELECT s.id, s.zone_id FROM seats s WHERE s.id = ?', [parseInt(seatRef, 10) || 0]);
  return s ? { seatId: s.id, zoneId: s.zone_id } : { seatId: null, zoneId: null };
}

function validate(d) {
  if (!CATEGORIES[d.category]) throw new AppError('Choose a category.');
  if (!PRIORITIES.includes(d.priority)) throw new AppError('Choose a priority.');
  const title = String(d.title || '').trim(); const description = String(d.description || '').trim();
  if (title.length < 5 || title.length > 150) throw new AppError('Title must be 5-150 characters.');
  if (description.length < 10 || description.length > 3000) throw new AppError('Please describe the problem (10-3000 characters).');
  return { title, description };
}

async function create(user, d, photo, ip) {
  const { title, description } = validate(d);
  const { seatId, zoneId } = await resolveSeat(d.seat_id);
  const due = D.fmtDateTime(D.addMinutes(new Date(), (await slaHours(d.priority)) * 60));
  const now = D.nowStr();
  const r = await db.query(
    `INSERT INTO complaints (user_id, category, priority, title, description, seat_id, zone_id, photo, anonymous, status, sla_due, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?, 'open', ?, ?, ?)`,
    [user.id, d.category, d.priority, title, description, seatId, zoneId, photo || null, d.anonymous ? 1 : 0, due, now, now]);
  await audit.log({ userId: user.id, action: 'complaint_created', entity: 'complaint', entityId: r.insertId, details: `${d.category}/${d.priority}`, ip });
  await notifications.notifyStaff(d.priority === 'urgent' ? 'danger' : 'warning', `New ${d.priority} complaint`, title, `/admin/complaints/${r.insertId}`);
  return r.insertId;
}

async function vote(id, user) {
  const [c] = await db.query('SELECT id, status FROM complaints WHERE id = ? AND is_deleted = 0', [id]);
  if (!c) throw new AppError('Complaint not found.', 404);
  if (!OPEN.includes(c.status)) throw new AppError('This complaint is already resolved.', 409);
  const r = await db.query('INSERT IGNORE INTO complaint_votes (complaint_id, user_id) VALUES (?,?)', [id, user.id]);
  if (!r.affectedRows) throw new AppError('You already said "me too" on this complaint.', 409);
}

async function get(id, viewer) {
  const [c] = await db.query(
    `SELECT c.*, u.name AS author, u.email AS author_email, a.name AS assignee, s.label AS seat_label, z.name AS zone_name,
            (SELECT COUNT(*) FROM complaint_votes v WHERE v.complaint_id = c.id) AS votes
       FROM complaints c JOIN users u ON u.id = c.user_id LEFT JOIN users a ON a.id = c.assigned_to LEFT JOIN seats s ON s.id = c.seat_id LEFT JOIN zones z ON z.id = c.zone_id
      WHERE c.id = ? AND c.is_deleted = 0`, [id]);
  if (!c) return null;
  const staff = ['admin', 'staff'].includes(viewer.role);
  if (!staff && c.user_id !== viewer.id) return null;
  const comments = await db.query(
    `SELECT m.*, u.name, u.role FROM complaint_comments m JOIN users u ON u.id = m.user_id WHERE m.complaint_id = ? ${staff ? '' : "AND m.kind <> 'internal'"} ORDER BY m.id`, [id]);
  return { ...c, comments, overdue: OPEN.includes(c.status) && c.sla_due < D.nowStr(), canReopen: ['resolved', 'closed'].includes(c.status) && c.resolved_at && c.resolved_at >= D.fmtDateTime(D.addMinutes(new Date(), -7 * 24 * 60)) };
}

async function addComment(id, user, body, internal, ip) {
  const text = String(body || '').trim();
  if (text.length < 2 || text.length > 1000) throw new AppError('Write a message (up to 1000 characters).');
  const c = await get(id, user);
  if (!c) throw new AppError('Complaint not found.', 404);
  const staff = ['admin', 'staff'].includes(user.role);
  const kind = staff && internal ? 'internal' : 'reply';
  await db.query('INSERT INTO complaint_comments (complaint_id, user_id, body, kind, created_at) VALUES (?,?,?,?,?)', [id, user.id, text, kind, D.nowStr()]);
  await db.query('UPDATE complaints SET updated_at = ? WHERE id = ?', [D.nowStr(), id]);
  if (kind === 'reply') {
    if (staff && c.user_id !== user.id) await notifications.create(c.user_id, 'info', 'New reply on your complaint', text.slice(0, 150), `/complaints/${id}`);
    else if (!staff && c.assigned_to) await notifications.create(c.assigned_to, 'info', 'Student replied', text.slice(0, 150), `/admin/complaints/${id}`);
  }
  await audit.log({ userId: user.id, action: `complaint_${kind}`, entity: 'complaint', entityId: id, ip });
}

async function setStatus(id, status, actor, note, ip) {
  if (!STATUSES.includes(status)) throw new AppError('Unknown status.');
  const [c] = await db.query('SELECT * FROM complaints WHERE id = ? AND is_deleted = 0', [id]);
  if (!c) throw new AppError('Complaint not found.', 404);
  if (status === 'assigned' && !c.assigned_to) throw new AppError('Assign the complaint to a staff member first.');
  const resolvedAt = ['resolved', 'closed'].includes(status) ? (c.resolved_at || D.nowStr()) : null;
  await db.query('UPDATE complaints SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ?', [status, resolvedAt, D.nowStr(), id]);
  const label = status.replace('_', ' ');
  await db.query("INSERT INTO complaint_comments (complaint_id, user_id, body, kind, created_at) VALUES (?,?,?, 'status', ?)", [id, actor.id, `Status changed to ${label}${note ? `: ${String(note).slice(0, 300)}` : ''}`, D.nowStr()]);
  await notifications.create(c.user_id, status === 'resolved' ? 'success' : 'info', `Complaint ${label}`, c.title, `/complaints/${id}`);
  await audit.log({ userId: actor.id, action: 'complaint_status', entity: 'complaint', entityId: id, details: status, ip });
}

async function assign(id, staffId, actor, ip) {
  const [st] = await db.query("SELECT id, name FROM users WHERE id = ? AND role IN ('admin','staff') AND status = 'active'", [parseInt(staffId, 10) || 0]);
  if (!st) throw new AppError('Choose a staff member.');
  const [c] = await db.query('SELECT status, title FROM complaints WHERE id = ?', [id]);
  if (!c) throw new AppError('Complaint not found.', 404);
  await db.query('UPDATE complaints SET assigned_to = ?, status = IF(status IN (\'open\',\'reopened\'), \'assigned\', status), updated_at = ? WHERE id = ?', [st.id, D.nowStr(), id]);
  await db.query("INSERT INTO complaint_comments (complaint_id, user_id, body, kind, created_at) VALUES (?,?,?, 'status', ?)", [id, actor.id, `Assigned to ${st.name}`, D.nowStr()]);
  if (st.id !== actor.id) await notifications.create(st.id, 'info', 'Complaint assigned to you', c.title, `/admin/complaints/${id}`);
  await audit.log({ userId: actor.id, action: 'complaint_assigned', entity: 'complaint', entityId: id, details: st.name, ip });
}

async function reopen(id, user, ip) {
  const c = await get(id, user);
  if (!c || c.user_id !== user.id) throw new AppError('Complaint not found.', 404);
  if (!c.canReopen) throw new AppError('A complaint can only be reopened within 7 days of being resolved.', 409);
  const due = D.fmtDateTime(D.addMinutes(new Date(), (await slaHours(c.priority)) * 60));
  await db.query("UPDATE complaints SET status = 'reopened', resolved_at = NULL, sla_due = ?, escalated = 0, updated_at = ? WHERE id = ?", [due, D.nowStr(), id]);
  await db.query("INSERT INTO complaint_comments (complaint_id, user_id, body, kind, created_at) VALUES (?,?,?, 'status', ?)", [id, user.id, 'Reopened by the student', D.nowStr()]);
  await notifications.notifyStaff('warning', 'Complaint reopened', c.title, `/admin/complaints/${id}`);
  await audit.log({ userId: user.id, action: 'complaint_reopened', entity: 'complaint', entityId: id, ip });
}

async function rate(id, user, rating, comment) {
  const c = await get(id, user);
  if (!c || c.user_id !== user.id) throw new AppError('Complaint not found.', 404);
  if (!['resolved', 'closed'].includes(c.status)) throw new AppError('You can rate a complaint after it is resolved.', 409);
  const r = parseInt(rating, 10);
  if (!(r >= 1 && r <= 5)) throw new AppError('Choose 1 to 5 stars.');
  await db.query('UPDATE complaints SET rating = ?, rating_comment = ? WHERE id = ?', [r, String(comment || '').slice(0, 255) || null, id]);
  if (r <= 2) {
    await db.query("UPDATE complaints SET status = 'reopened', resolved_at = NULL, escalated = 0, updated_at = ? WHERE id = ?", [D.nowStr(), id]);
    await notifications.notifyStaff('danger', 'Low rating: complaint reopened', `${c.title} was rated ${r}/5.`, `/admin/complaints/${id}`);
  }
}

async function listFor(userId) {
  return db.query(
    `SELECT c.*, (SELECT COUNT(*) FROM complaint_votes v WHERE v.complaint_id = c.id) AS votes FROM complaints c WHERE c.user_id = ? AND c.is_deleted = 0 ORDER BY c.id DESC LIMIT 100`, [userId]);
}

async function adminList({ q = '', status = '', priority = '', category = '', page = 1, perPage = 15 }) {
  const where = ['c.is_deleted = 0']; const p = [];
  if (q) { where.push('(c.title LIKE ? OR u.name LIKE ? OR c.description LIKE ?)'); p.push(...Array(3).fill(`%${q}%`)); }
  if (STATUSES.includes(status)) { where.push('c.status = ?'); p.push(status); }
  if (status === 'overdue') { where.push("c.status IN ('open','assigned','in_progress','reopened') AND c.sla_due < ?"); p.push(D.nowStr()); }
  if (PRIORITIES.includes(priority)) { where.push('c.priority = ?'); p.push(priority); }
  if (CATEGORIES[category]) { where.push('c.category = ?'); p.push(category); }
  const w = where.join(' AND ');
  const [{ n }] = await db.query(`SELECT COUNT(*) AS n FROM complaints c JOIN users u ON u.id = c.user_id WHERE ${w}`, p);
  const rows = await db.query(
    `SELECT c.*, u.name AS author, a.name AS assignee FROM complaints c JOIN users u ON u.id = c.user_id LEFT JOIN users a ON a.id = c.assigned_to
      WHERE ${w} ORDER BY FIELD(c.status,'open','reopened','assigned','in_progress','resolved','closed'), FIELD(c.priority,'urgent','high','normal','low'), c.id DESC LIMIT ? OFFSET ?`, [...p, perPage, (page - 1) * perPage]);
  const now = D.nowStr();
  return { rows: rows.map((r) => ({ ...r, overdue: OPEN.includes(r.status) && r.sla_due < now })), total: n, pages: Math.max(Math.ceil(n / perPage), 1) };
}

async function stats() {
  const now = D.nowStr();
  const [o] = await db.query("SELECT COUNT(*) AS n FROM complaints WHERE is_deleted = 0 AND status IN ('open','assigned','in_progress','reopened')");
  const [od] = await db.query("SELECT COUNT(*) AS n FROM complaints WHERE is_deleted = 0 AND status IN ('open','assigned','in_progress','reopened') AND sla_due < ?", [now]);
  const [avg] = await db.query("SELECT AVG(TIMESTAMPDIFF(MINUTE, created_at, resolved_at)) / 60 AS h, AVG(rating) AS r FROM complaints WHERE is_deleted = 0 AND resolved_at IS NOT NULL");
  const cats = await db.query('SELECT category, COUNT(*) AS n FROM complaints WHERE is_deleted = 0 GROUP BY category ORDER BY n DESC');
  return { open: o.n, overdue: od.n, avgHours: avg.h ? Math.round(avg.h * 10) / 10 : null, avgRating: avg.r ? Math.round(avg.r * 10) / 10 : null, cats: cats.map((c) => ({ name: CATEGORIES[c.category] || c.category, n: c.n })) };
}

/** Daily: tell admins about complaints past their SLA (once) and unassigned ones older than a day. */
async function escalate() {
  const now = D.nowStr();
  const late = await db.query("SELECT id, title, priority FROM complaints WHERE is_deleted = 0 AND escalated = 0 AND status IN ('open','assigned','in_progress','reopened') AND sla_due < ?", [now]);
  for (const c of late) {
    await db.query('UPDATE complaints SET escalated = 1 WHERE id = ?', [c.id]);
    await notifications.notifyStaff('danger', 'Complaint past its SLA', `${c.title} (${c.priority}) is overdue.`, `/admin/complaints/${c.id}`);
  }
  const unassigned = await db.query("SELECT id, title FROM complaints WHERE is_deleted = 0 AND assigned_to IS NULL AND status = 'open' AND created_at < ? AND escalated = 0", [D.fmtDateTime(D.addMinutes(new Date(), -24 * 60))]);
  for (const c of unassigned) {
    await db.query('UPDATE complaints SET escalated = 1 WHERE id = ?', [c.id]);
    await notifications.notifyStaff('warning', 'Unassigned complaint', `${c.title} has had no owner for over a day.`, `/admin/complaints/${c.id}`);
  }
  return late.length + unassigned.length;
}

module.exports = { CATEGORIES, PRIORITIES, STATUSES, OPEN, findSimilar, create, vote, get, addComment, setStatus, assign, reopen, rate, listFor, adminList, stats, escalate };
