'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const notifications = require('./notificationService');
const audit = require('./auditService');

const STATUSES = ['present', 'late', 'absent', 'leave'];

/* ---------- automatic records (called by the booking service) ---------- */
async function onCheckIn(b) {
  const S = await settingsService.getSettings();
  const date = b.start_time.slice(0, 10);
  const now = new Date();
  const late = now > D.addMinutes(D.parseDT(b.start_time), S.late_minutes);
  const status = late ? 'late' : 'present';
  const stamp = D.nowStr();
  const [row] = await db.query('SELECT * FROM attendance WHERE user_id = ? AND att_date = ?', [b.user_id, date]);
  if (!row) {
    await db.query(
      "INSERT INTO attendance (user_id, att_date, status, in_time, source, booking_id, created_at, updated_at) VALUES (?,?,?,?, 'auto', ?, ?, ?)",
      [b.user_id, date, status, stamp, b.id, stamp, stamp],
    );
  } else if (!row.in_time || ['absent', 'leave'].includes(row.status)) {
    await db.query('UPDATE attendance SET status = ?, in_time = COALESCE(in_time, ?), booking_id = COALESCE(booking_id, ?), updated_at = ? WHERE id = ?', [status, stamp, b.id, stamp, row.id]);
  }
}

async function onCheckOut(b, at = null) {
  const date = b.start_time.slice(0, 10);
  const out = at || D.nowStr();
  const [{ mins }] = await db.query(
    `SELECT COALESCE(SUM(TIMESTAMPDIFF(MINUTE, checked_in_at, checked_out_at)), 0) AS mins FROM bookings
      WHERE user_id = ? AND DATE(start_time) = ? AND checked_in_at IS NOT NULL AND checked_out_at IS NOT NULL`,
    [b.user_id, date],
  );
  await db.query('UPDATE attendance SET out_time = ?, minutes = ?, updated_at = ? WHERE user_id = ? AND att_date = ?', [out, Number(mins), D.nowStr(), b.user_id, date]);
}

/* ---------- manual marking by staff ---------- */
async function markManual(date, entries, reason, actor, ip) {
  if (!D.isValidDate(date)) throw new AppError('Choose a valid date.');
  const why = String(reason || '').trim();
  const todo = Object.entries(entries || {}).filter(([, st]) => STATUSES.includes(st));
  if (!todo.length) throw new AppError('Nothing to save. Pick a status for at least one student.');
  if (why.length < 3) throw new AppError('Please give a short reason for the change.');
  const now = D.nowStr();
  for (const [uid, st] of todo) {
    const id = parseInt(uid, 10);
    if (!id) continue;
    await db.query(
      `INSERT INTO attendance (user_id, att_date, status, source, note, updated_by, created_at, updated_at) VALUES (?,?,?, 'manual', ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE status = ?, source = 'manual', note = ?, updated_by = ?, updated_at = ?`,
      [id, date, st, why.slice(0, 255), actor.id, now, now, st, why.slice(0, 255), actor.id, now],
    );
    await audit.log({ userId: actor.id, action: 'attendance_marked', entity: 'attendance', entityId: id, details: `${date} ${st}: ${why}`, ip });
  }
  return todo.length;
}

/* ---------- leave ---------- */
async function requestLeave(userId, d) {
  if (!D.isValidDate(d.from_date) || !D.isValidDate(d.to_date) || d.from_date > d.to_date) throw new AppError('Choose a valid date range.');
  if (d.to_date < D.todayStr()) throw new AppError('Leave dates cannot be in the past.');
  const days = (D.parseDT(d.to_date) - D.parseDT(d.from_date)) / 864e5 + 1;
  if (days > 60) throw new AppError('Leave can be at most 60 days at a time.');
  const reason = String(d.reason || '').trim();
  if (reason.length < 5 || reason.length > 500) throw new AppError('Please explain the reason (5-500 characters).');
  const res = await db.query('INSERT INTO leave_requests (user_id, from_date, to_date, reason, attachment, created_at) VALUES (?,?,?,?,?,?)',
    [userId, d.from_date, d.to_date, reason, d.attachment || null, D.nowStr()]);
  await notifications.notifyStaff('info', 'New leave request', `A student asked for leave ${D.dispDate(d.from_date)} to ${D.dispDate(d.to_date)}.`, '/admin/attendance/leaves');
  return res.insertId;
}

async function reviewLeave(id, approve, note, actor, ip) {
  const [lr] = await db.query('SELECT * FROM leave_requests WHERE id = ?', [id]);
  if (!lr || lr.status !== 'pending') throw new AppError('This leave request was already reviewed.', 409);
  if (!approve && String(note || '').trim().length < 3) throw new AppError('Please give a reason when rejecting.');
  await db.query('UPDATE leave_requests SET status = ?, reviewed_by = ?, review_note = ? WHERE id = ?', [approve ? 'approved' : 'rejected', actor.id, String(note || '').slice(0, 255) || null, id]);
  if (approve) {
    const now = D.nowStr();
    for (let t = D.parseDT(lr.from_date); D.fmtDate(t) <= lr.to_date; t.setDate(t.getDate() + 1)) {
      await db.query(
        `INSERT INTO attendance (user_id, att_date, status, source, note, updated_by, created_at, updated_at) VALUES (?,?, 'leave', 'manual', 'Approved leave', ?, ?, ?)
         ON DUPLICATE KEY UPDATE status = IF(status IN ('present','late'), status, 'leave'), updated_at = ?`,
        [lr.user_id, D.fmtDate(t), actor.id, now, now, now],
      );
    }
  }
  await notifications.create(lr.user_id, approve ? 'success' : 'danger', `Leave ${approve ? 'approved' : 'rejected'}`,
    `${D.dispDate(lr.from_date)} to ${D.dispDate(lr.to_date)}${note ? `: ${note}` : ''}`, '/attendance');
  await audit.log({ userId: actor.id, action: approve ? 'leave_approved' : 'leave_rejected', entity: 'leave', entityId: id, ip });
}

/* ---------- views of the data ---------- */
function monthRange(ym) {
  const m = /^(\d{4})-(\d{2})$/.test(ym || '') ? ym : D.todayStr().slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(y, mo, 0).getDate();
  return { ym: m, y, mo, last, from: `${m}-01`, to: `${m}-${D.pad(last)}` };
}

const pct = (p, l, a) => (p + l + a ? Math.round(((p + l) / (p + l + a)) * 1000) / 10 : null);

async function monthFor(userId, ym) {
  const r = monthRange(ym);
  const rows = await db.query('SELECT * FROM attendance WHERE user_id = ? AND att_date BETWEEN ? AND ? ORDER BY att_date', [userId, r.from, r.to]);
  const byDay = {};
  rows.forEach((x) => { byDay[Number(x.att_date.slice(8, 10))] = x; });
  const c = { present: 0, late: 0, absent: 0, leave: 0 };
  let minutes = 0;
  rows.forEach((x) => { c[x.status] += 1; minutes += x.minutes; });
  const first = (new Date(r.y, r.mo - 1, 1).getDay() + 6) % 7; // Monday first
  return { ...r, rows, byDay, counts: c, percent: pct(c.present, c.late, c.absent), hours: Math.round((minutes / 60) * 10) / 10, firstDow: first, today: D.todayStr() };
}

async function streak(userId) {
  const rows = await db.query("SELECT att_date, status FROM attendance WHERE user_id = ? AND att_date <= ? ORDER BY att_date DESC LIMIT 120", [userId, D.todayStr()]);
  let n = 0; let expect = D.parseDT(D.todayStr());
  if (rows.length && rows[0].att_date !== D.fmtDate(expect)) expect.setDate(expect.getDate() - 1); // today may still be pending
  for (const r of rows) {
    if (r.att_date !== D.fmtDate(expect)) break;
    if (['present', 'late'].includes(r.status)) n += 1; else if (r.status !== 'leave') break;
    expect.setDate(expect.getDate() - 1);
  }
  return n;
}

async function board(date, zoneId) {
  const params = [date];
  let zoneJoin = '';
  if (zoneId) {
    zoneJoin = "AND EXISTS (SELECT 1 FROM bookings b JOIN seats s ON s.id = b.seat_id WHERE b.user_id = u.id AND DATE(b.start_time) = ? AND b.status <> 'cancelled' AND s.zone_id = ?)";
    params.push(date, zoneId);
  }
  return db.query(
    `SELECT u.id, u.name, u.email, u.member_no, a.status, a.in_time, a.out_time, a.minutes, a.source, a.note
       FROM users u LEFT JOIN attendance a ON a.user_id = u.id AND a.att_date = ?
      WHERE u.role = 'student' AND u.status = 'active' ${zoneJoin} ORDER BY u.name`, params);
}

async function monthlyReport(ym) {
  const r = monthRange(ym);
  const rows = await db.query(
    `SELECT u.id, u.name, u.email, u.member_no,
            SUM(a.status = 'present') AS present, SUM(a.status = 'late') AS late, SUM(a.status = 'absent') AS absent, SUM(a.status = 'leave') AS leave_days,
            COALESCE(SUM(a.minutes), 0) AS minutes
       FROM users u LEFT JOIN attendance a ON a.user_id = u.id AND a.att_date BETWEEN ? AND ?
      WHERE u.role = 'student' AND u.status = 'active' GROUP BY u.id ORDER BY u.name`, [r.from, r.to]);
  return { ...r, rows: rows.map((x) => ({ ...x, present: +x.present || 0, late: +x.late || 0, absent: +x.absent || 0, leave_days: +x.leave_days || 0, percent: pct(+x.present || 0, +x.late || 0, +x.absent || 0), hours: Math.round((x.minutes / 60) * 10) / 10 })) };
}

async function leaderboard(ym) {
  const r = monthRange(ym);
  return db.query(
    `SELECT u.name, ROUND(COALESCE(SUM(a.minutes), 0) / 60, 1) AS hours FROM users u JOIN attendance a ON a.user_id = u.id AND a.att_date BETWEEN ? AND ?
      WHERE u.leaderboard_opt = 1 AND u.status = 'active' GROUP BY u.id ORDER BY hours DESC LIMIT 10`, [r.from, r.to]);
}

/* ---------- nightly jobs ---------- */
/** Anyone who had a booking that never started becomes absent (unless on approved leave). */
async function closeOutDay(date) {
  const rows = await db.query(
    `SELECT DISTINCT b.user_id FROM bookings b WHERE DATE(b.start_time) = ? AND b.status = 'no_show'
        AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.user_id = b.user_id AND a.att_date = ?)`, [date, date]);
  const now = D.nowStr();
  for (const r of rows) {
    await db.query("INSERT IGNORE INTO attendance (user_id, att_date, status, source, note, created_at, updated_at) VALUES (?,?, 'absent', 'auto', 'Booked but did not check in', ?, ?)", [r.user_id, date, now, now]);
  }
  return rows.length;
}

async function lowAttendanceAlerts() {
  const S = await settingsService.getSettings();
  const from = D.fmtDate(D.addMinutes(new Date(), -30 * 24 * 60));
  const rows = await db.query(
    `SELECT a.user_id, SUM(a.status IN ('present','late')) AS ok, SUM(a.status = 'absent') AS bad FROM attendance a JOIN users u ON u.id = a.user_id
      WHERE a.att_date >= ? AND u.status = 'active' GROUP BY a.user_id`, [from]);
  let n = 0;
  for (const r of rows) {
    const total = (+r.ok || 0) + (+r.bad || 0);
    if (total < 5) continue;
    const p = ((+r.ok || 0) / total) * 100;
    if (p >= S.low_attendance_pct) continue;
    const [recent] = await db.query("SELECT id FROM notifications WHERE user_id = ? AND title = 'Low attendance' AND created_at >= ? LIMIT 1", [r.user_id, D.fmtDateTime(D.addMinutes(new Date(), -7 * 24 * 60))]);
    if (recent) continue;
    await notifications.create(r.user_id, 'warning', 'Low attendance', `Your attendance over the last 30 days is ${Math.round(p)}%, below ${S.low_attendance_pct}%.`, '/attendance');
    n += 1;
  }
  return n;
}

module.exports = { STATUSES, onCheckIn, onCheckOut, markManual, requestLeave, reviewLeave, monthFor, streak, board, monthlyReport, leaderboard, closeOutDay, lowAttendanceAlerts, monthRange };
