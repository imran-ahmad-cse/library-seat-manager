'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const sql = require('./noticeSql');
const notifications = require('./notificationService');
const audit = require('./auditService');

const TYPES = ['general', 'important', 'urgent', 'holiday', 'exam', 'event', 'fee'];

/** First unread urgent notice for the red banner. */
async function urgentUnread(u) {
  const now = D.nowStr();
  const [row] = await db.query(
    `SELECT n.id, n.title FROM notices n WHERE n.ntype = 'urgent' AND ${sql.visible('n')}
        AND NOT EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?)
      ORDER BY n.publish_at DESC LIMIT 1`,
    [...sql.visibleParams(u, now), u.id],
  );
  return row || null;
}

/** Notice board for a user: pinned first. archive=true shows expired notices instead. */
async function board(u, { q = '', type = '', archive = false }) {
  const now = D.nowStr();
  const where = []; const params = [];
  if (archive) {
    where.push('(n.is_deleted = 0 AND n.expires_at IS NOT NULL AND n.expires_at <= ? AND n.publish_at <= ?)'); params.push(now, now);
  } else { where.push(sql.visible('n')); params.push(...sql.visibleParams(u, now)); }
  if (q) { where.push('(n.title LIKE ? OR n.body LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  if (TYPES.includes(type)) { where.push('n.ntype = ?'); params.push(type); }
  return db.query(
    `SELECT n.*, r.read_at, r.acked_at FROM notices n
       LEFT JOIN notice_reads r ON r.notice_id = n.id AND r.user_id = ?
      WHERE ${where.join(' AND ')} ORDER BY n.pinned DESC, n.publish_at DESC LIMIT 100`,
    [u.id, ...params],
  );
}

async function getForUser(u, id) {
  const now = D.nowStr();
  const [n] = await db.query(
    `SELECT n.*, r.read_at, r.acked_at FROM notices n LEFT JOIN notice_reads r ON r.notice_id = n.id AND r.user_id = ?
      WHERE n.id = ? AND (${sql.visible('n')} OR (n.is_deleted = 0 AND n.publish_at <= ?))`,
    [u.id, id, ...sql.visibleParams(u, now), now],
  );
  return n || null;
}

async function markRead(userId, noticeId, ack = false) {
  const now = D.nowStr();
  await db.query(
    `INSERT INTO notice_reads (notice_id, user_id, read_at, acked_at) VALUES (?,?,?,?)
     ON DUPLICATE KEY UPDATE acked_at = IF(? = 1 AND acked_at IS NULL, VALUES(acked_at), acked_at)`,
    [noticeId, userId, now, ack ? now : null, ack ? 1 : 0],
  );
}

async function create(data, actor, ip) {
  const title = String(data.title || '').trim();
  const body = String(data.body || '').trim();
  if (title.length < 3 || title.length > 150) throw new AppError('Title must be 3-150 characters.');
  if (body.length < 3 || body.length > 5000) throw new AppError('Write the notice text (up to 5000 characters).');
  if (!TYPES.includes(data.ntype)) throw new AppError('Choose a notice type.');
  const audience = ['all', 'role', 'zone', 'overdue', 'selected'].includes(data.audience) ? data.audience : 'all';
  let value = null;
  let targets = [];
  if (audience === 'role') {
    if (!['student', 'staff', 'mentor', 'admin'].includes(data.audience_role)) throw new AppError('Choose a role for this notice.');
    value = data.audience_role;
  }
  if (audience === 'zone') {
    const [z] = await db.query('SELECT id FROM zones WHERE id = ?', [parseInt(data.audience_zone, 10) || 0]);
    if (!z) throw new AppError('Choose a zone for this notice.');
    value = String(z.id);
  }
  if (audience === 'selected') {
    const refs = String(data.audience_users || '').split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 200);
    if (!refs.length) throw new AppError('List the students (email, phone or member number, one per line).');
    targets = await db.query('SELECT id FROM users WHERE email IN (?) OR phone IN (?) OR member_no IN (?) OR student_id IN (?)', [refs, refs, refs, refs]);
    if (!targets.length) throw new AppError('None of the listed students were found.');
  }
  const publish = data.publish_at ? String(data.publish_at).replace('T', ' ') + ':00' : D.nowStr();
  const expires = data.expires_at ? String(data.expires_at).replace('T', ' ') + ':00' : null;
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(publish) || (expires && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(expires))) throw new AppError('Check the publish and expiry date/time.');
  if (expires && expires <= publish) throw new AppError('The expiry must be after the publish time.');
  const res = await db.query(
    `INSERT INTO notices (title, body, ntype, attachment, pinned, publish_at, expires_at, audience, audience_value, ack_required, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [title, body, data.ntype, data.attachment || null, data.pinned ? 1 : 0, publish, expires, audience, value, data.ack_required || data.ntype === 'important' ? 1 : 0, actor.id, D.nowStr()],
  );
  for (const t of targets) await db.query('INSERT IGNORE INTO notice_targets (notice_id, user_id) VALUES (?,?)', [res.insertId, t.id]);
  await audit.log({ userId: actor.id, action: 'notice_created', entity: 'notice', entityId: res.insertId, details: `${data.ntype}: ${title}`, ip });
  if (publish <= D.nowStr()) await notifyAudience(res.insertId);
  return res.insertId;
}

/** Creates a bell notification for everyone who can see the notice (once). */
async function notifyAudience(id) {
  const res = await db.query('UPDATE notices SET notified = 1 WHERE id = ? AND notified = 0', [id]);
  if (!res.affectedRows) return 0;
  const [n] = await db.query('SELECT * FROM notices WHERE id = ?', [id]);
  const users = await db.query("SELECT id, role FROM users WHERE status = 'active'");
  const now = D.nowStr();
  let sent = 0;
  for (const u of users) {
    if (u.id === n.created_by) continue;
    const [vis] = await db.query(`SELECT 1 AS ok FROM notices n WHERE n.id = ? AND ${sql.visible('n')}`, [id, ...sql.visibleParams(u, now)]);
    if (!vis) continue;
    await notifications.create(u.id, n.ntype === 'urgent' ? 'danger' : 'info', `Notice: ${n.title}`.slice(0, 120), n.body.slice(0, 200), `/notices/${id}`);
    sent += 1;
  }
  return sent;
}

async function remove(id, actor, ip) {
  const r = await db.query('UPDATE notices SET is_deleted = 1 WHERE id = ?', [id]);
  if (!r.affectedRows) throw new AppError('Notice not found.', 404);
  await audit.log({ userId: actor.id, action: 'notice_deleted', entity: 'notice', entityId: id, ip });
}

async function stats(id) {
  const [n] = await db.query('SELECT * FROM notices WHERE id = ?', [id]);
  if (!n) return null;
  const aud = await db.query("SELECT id, name, email, role FROM users WHERE status = 'active' AND role IN ('student','mentor')");
  const reads = await db.query('SELECT user_id, read_at, acked_at FROM notice_reads WHERE notice_id = ?', [id]);
  const map = new Map(reads.map((r) => [r.user_id, r]));
  const now = D.nowStr();
  const people = [];
  for (const u of aud) {
    const [vis] = await db.query(`SELECT 1 AS ok FROM notices n WHERE n.id = ? AND ${sql.visible('n')}`, [id, ...sql.visibleParams(u, now)]);
    if (vis || n.publish_at > now) people.push({ ...u, read: map.get(u.id) || null });
  }
  return { notice: n, people, readCount: people.filter((p) => p.read).length, ackCount: people.filter((p) => p.read && p.read.acked_at).length };
}

async function remindUnread(id, actor) {
  const s = await stats(id);
  if (!s) throw new AppError('Notice not found.', 404);
  let n = 0;
  for (const p of s.people.filter((x) => !x.read || (s.notice.ack_required && !x.read.acked_at))) {
    await notifications.create(p.id, 'warning', 'Please read this notice', s.notice.title, `/notices/${id}`); n += 1;
  }
  await audit.log({ userId: actor.id, action: 'notice_reminder', entity: 'notice', entityId: id, details: `${n} reminded` });
  return n;
}

/** Daily/minute job: send bell notifications for scheduled notices that just went live. */
async function publishScheduled() {
  const due = await db.query('SELECT id FROM notices WHERE notified = 0 AND is_deleted = 0 AND publish_at <= ?', [D.nowStr()]);
  for (const n of due) await notifyAudience(n.id);
  return due.length;
}

/* ---- holidays ---- */
async function holidayFor(dateStr, conn = null) {
  const [h] = await db.run(conn, 'SELECT * FROM holidays WHERE hdate = ?', [dateStr]);
  return h || null;
}

async function addHoliday(data, actor, ip) {
  if (!D.isValidDate(data.hdate)) throw new AppError('Choose a valid date.');
  const title = String(data.title || '').trim();
  if (title.length < 2 || title.length > 120) throw new AppError('Give the holiday a title.');
  const htype = data.htype === 'special' ? 'special' : 'closed';
  const re = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (htype === 'special' && (!re.test(data.open_time || '') || !re.test(data.close_time || '') || data.open_time >= data.close_time)) throw new AppError('Special hours need a valid opening and closing time.');
  try {
    const r = await db.query('INSERT INTO holidays (hdate, title, htype, open_time, close_time, created_by, created_at) VALUES (?,?,?,?,?,?,?)',
      [data.hdate, title, htype, htype === 'special' ? data.open_time : null, htype === 'special' ? data.close_time : null, actor.id, D.nowStr()]);
    await audit.log({ userId: actor.id, action: 'holiday_added', entity: 'holiday', entityId: r.insertId, details: `${data.hdate} ${htype} ${title}`, ip });
    let cancelled = 0;
    if (htype === 'closed') {
      const bookings = require('./bookingService');
      const rows = await db.query("SELECT id, user_id, seat_id, start_time, end_time FROM bookings WHERE DATE(start_time) = ? AND status = 'booked'", [data.hdate]);
      for (const b of rows) {
        const u = await db.query("UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'booked'", [D.nowStr(), b.id]);
        if (!u.affectedRows) continue;
        cancelled += 1;
        await notifications.create(b.user_id, 'warning', 'Booking cancelled: library closed', `The library is closed on ${D.dispDate(data.hdate)} (${title}). Your booking was cancelled.`, '/my-bookings');
        await audit.log({ userId: actor.id, action: 'booking_auto_cancelled_holiday', entity: 'booking', entityId: b.id, details: title, ip });
      }
      void bookings;
    }
    return { id: r.insertId, cancelled };
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new AppError('That date already has a holiday entry.', 409);
    throw err;
  }
}

async function removeHoliday(id, actor, ip) {
  await db.query('DELETE FROM holidays WHERE id = ?', [id]);
  await audit.log({ userId: actor.id, action: 'holiday_removed', entity: 'holiday', entityId: id, ip });
}

module.exports = { TYPES, urgentUnread, board, getForUser, markRead, create, remove, stats, remindUnread, publishScheduled, notifyAudience, holidayFor, addHoliday, removeHoliday };
