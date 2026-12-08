'use strict';
// Core booking rules live here: creation, cancel, check-in/out, extend, waitlist and the
// maintenance jobs (auto-release, overstay, reminders).
const crypto = require('crypto');
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const penalties = require('./penaltyService');
const notifications = require('./notificationService');
const audit = require('./auditService');
const attendance = require('./attendanceService');

const FROM_JOINS = `FROM bookings b
  JOIN seats s ON s.id = b.seat_id
  JOIN zones z ON z.id = s.zone_id
  JOIN users u ON u.id = b.user_id`;
const BASE_SELECT = `SELECT b.*, s.label AS seat_label, s.zone_id, z.name AS zone_name,
  u.name AS user_name, u.email AS user_email ${FROM_JOINS}`;

const isStaff = (actor) => actor && ['admin', 'staff'].includes(actor.role);

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

function assertAccess(booking, actor) {
  if (!actor || (booking.user_id !== actor.id && !isStaff(actor))) {
    throw new AppError('You do not have access to this booking.', 403);
  }
}

async function getById(id, conn = null) {
  const rows = await db.run(conn, `${BASE_SELECT} WHERE b.id = ?`, [id]);
  return rows[0] || null;
}

async function lockBooking(conn, id) {
  const [bk] = await db.run(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE', [id]);
  if (!bk) throw new AppError('Booking not found.', 404);
  return bk;
}

/* ------------------------------------------------------------------ create */

/**
 * Create a booking. Everything runs in one transaction; the user row and the seat row are
 * locked first so two simultaneous requests can never both pass the overlap checks.
 * `override` (staff only, set by the route) skips the personal limits.
 */
async function create({ userId, seatId, start, end, override = false, actorId = null, ip = null }) {
  const id = await db.tx(async (conn) => {
    const S = await settingsService.getSettings(conn);

    const [user] = await db.run(conn, 'SELECT id, name, status FROM users WHERE id = ? FOR UPDATE', [userId]);
    if (!user) throw new AppError('User not found.', 404);
    if (!override && user.status !== 'active') throw new AppError('Your account is not active.', 403);

    const [seat] = await db.run(conn, 'SELECT * FROM seats WHERE id = ? FOR UPDATE', [seatId]);
    if (!seat) throw new AppError('Seat not found.', 404);
    if (seat.status !== 'active') throw new AppError(`Seat ${seat.label} is not available (${seat.status}).`, 409);

    const now = new Date();
    let st = D.parseDT(start);
    const en = D.parseDT(end);
    if (en <= now) throw new AppError('That time slot is already over.');
    if (st < now && !override) { st = new Date(now); st.setSeconds(0, 0); } // slot in progress: starts now
    if (en <= st) throw new AppError('End time must be after the start time.');

    if (!override) {
      if (en - st < 30 * 60000) throw new AppError('Bookings must be at least 30 minutes long. This slot is almost over.');
      const maxDay = new Date();
      maxDay.setDate(maxDay.getDate() + S.max_advance_days);
      if (D.fmtDate(st) > D.fmtDate(maxDay)) {
        throw new AppError(`You can only book up to ${S.max_advance_days} days in advance.`);
      }
      const day = D.fmtDate(st);
      const [hol] = await db.run(conn, 'SELECT * FROM holidays WHERE hdate = ?', [day]);
      if (hol && hol.htype === 'closed') throw new AppError(`The library is closed on ${D.dispDate(day)} (${hol.title}).`, 409);
      const openT = hol && hol.open_time ? hol.open_time : S.open_time;
      const closeT = hol && hol.close_time ? hol.close_time : S.close_time;
      const open = D.parseDT(`${day} ${openT}:00`);
      const close = D.parseDT(`${day} ${closeT}:00`);
      if (st < open || en > close) throw new AppError(`The library is open ${openT} - ${closeT} on that day.`);
      if (S.block_booking_overdue) {
        const cutoff = D.fmtDate(D.addMinutes(new Date(), -S.overdue_block_days * 24 * 60));
        const od = await db.run(conn, "SELECT id FROM fee_invoices WHERE user_id = ? AND status = 'overdue' AND due_date <= ? LIMIT 1", [userId, cutoff]);
        if (od.length) throw new AppError('You have overdue fees. Please pay them on the Fees page to book new seats.', 403);
      }
      const ban = await penalties.getActiveBan(userId);
      if (ban) {
        throw new AppError(`Booking is suspended until ${D.dispDateTime(ban.expires_at)} because of repeated no-shows.`, 403);
      }
    }

    const stS = D.fmtDateTime(st);
    const enS = D.fmtDateTime(en);

    const seatClash = await db.run(
      conn,
      "SELECT id FROM bookings WHERE seat_id = ? AND status IN ('booked','checked_in') AND start_time < ? AND end_time > ? LIMIT 1",
      [seatId, enS, stS],
    );
    if (seatClash.length) throw new AppError('Sorry, this seat was just booked by someone else for that time.', 409);

    if (!override) {
      const userClash = await db.run(
        conn,
        "SELECT id FROM bookings WHERE user_id = ? AND status IN ('booked','checked_in') AND start_time < ? AND end_time > ? LIMIT 1",
        [userId, enS, stS],
      );
      if (userClash.length) throw new AppError('You already have a booking that overlaps this time.', 409);

      const [{ mins }] = await db.run(
        conn,
        `SELECT COALESCE(SUM(TIMESTAMPDIFF(MINUTE, start_time, end_time)), 0) AS mins FROM bookings
          WHERE user_id = ? AND DATE(start_time) = ? AND status IN ('booked','checked_in','completed')`,
        [userId, D.fmtDate(st)],
      );
      const requested = (en - st) / 60000;
      if (Number(mins) + requested > S.max_hours_per_day * 60) {
        throw new AppError(`You can book at most ${S.max_hours_per_day} hours per day.`, 409);
      }
    }

    const stamp = D.nowStr();
    let newId = null;
    for (let attempt = 0; attempt < 5 && !newId; attempt += 1) {
      try {
        const res = await db.run(
          conn,
          `INSERT INTO bookings (code, user_id, seat_id, start_time, end_time, status, created_by, created_at, updated_at)
           VALUES (?,?,?,?,?,'booked',?,?,?)`,
          [genCode(), userId, seatId, stS, enS, actorId || userId, stamp, stamp],
        );
        newId = res.insertId;
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY') throw err;
        if (/uq_seat_active/.test(err.message)) throw new AppError('Sorry, this seat was just booked by someone else.', 409);
        // otherwise the random code collided: try another one
      }
    }
    if (!newId) throw new AppError('Could not create the booking. Please try again.', 500);

    // If this user was waiting for a seat in this window, the wait is over.
    await db.run(
      conn,
      "UPDATE waitlist SET status = 'fulfilled' WHERE user_id = ? AND status IN ('waiting','notified') AND start_time < ? AND end_time > ?",
      [userId, enS, stS],
    );
    return newId;
  });

  const booking = await getById(id);
  await audit.log({
    userId: actorId || userId, action: override ? 'booking_created_override' : 'booking_created',
    entity: 'booking', entityId: id, details: `${booking.zone_name} ${booking.seat_label} ${booking.start_time}`, ip,
  });
  await notifications.create(
    userId, 'success', 'Seat booked',
    `${booking.zone_name} - seat ${booking.seat_label}, ${D.dispDate(booking.start_time)} ${D.dispTime(booking.start_time)} to ${D.dispTime(booking.end_time)}.`,
    `/bookings/${id}/confirmation`,
  );
  return booking;
}

/* ------------------------------------------------------------------ waitlist */

async function joinWaitlist({ userId, zoneId, start, end }) {
  const seatService = require('./seatService'); // required lazily to avoid a circular import
  if (D.parseDT(end) <= new Date()) throw new AppError('That time slot is already over.');
  const seats = await seatService.getSeatsWithStatus({ start, end, zoneId: zoneId || null, userId });
  if (seats.some((s) => s.status === 'available')) {
    throw new AppError('Seats are still available for that time. Please pick one and book it.', 409);
  }
  const dup = await db.query(
    "SELECT id FROM waitlist WHERE user_id = ? AND status = 'waiting' AND start_time < ? AND end_time > ? AND (zone_id <=> ?)",
    [userId, end, start, zoneId || null],
  );
  if (dup.length) throw new AppError('You are already on the waitlist for this time.', 409);
  const res = await db.query(
    "INSERT INTO waitlist (user_id, zone_id, start_time, end_time, status, created_at) VALUES (?,?,?,?,'waiting',?)",
    [userId, zoneId || null, start, end, D.nowStr()],
  );
  await audit.log({ userId, action: 'waitlist_joined', entity: 'waitlist', entityId: res.insertId });
  return res.insertId;
}

/** A seat was freed: tell the longest-waiting person whose window overlaps it. */
async function notifyWaitlist(seatId, start, end) {
  if (D.parseDT(end) <= new Date()) return;
  const [seat] = await db.query('SELECT zone_id FROM seats WHERE id = ?', [seatId]);
  if (!seat) return;
  const [next] = await db.query(
    `SELECT * FROM waitlist WHERE status = 'waiting' AND start_time < ? AND end_time > ?
       AND (zone_id IS NULL OR zone_id = ?) ORDER BY created_at, id LIMIT 1`,
    [end, start, seat.zone_id],
  );
  if (!next) return;
  await db.query("UPDATE waitlist SET status = 'notified', notified_at = ? WHERE id = ?", [D.nowStr(), next.id]);
  await notifications.create(
    next.user_id, 'info', 'A seat just opened up',
    `A seat is now free for ${D.dispDate(next.start_time)} ${D.dispTime(next.start_time)} - ${D.dispTime(next.end_time)}. Book it before someone else does.`,
    '/seats',
  );
}

/* ------------------------------------------------------------------ lifecycle actions */

async function cancel(id, actor, ip = null) {
  const bk = await db.tx(async (conn) => {
    const row = await lockBooking(conn, id);
    assertAccess(row, actor);
    if (row.status === 'checked_in' && !isStaff(actor)) {
      throw new AppError('You are already checked in. Please check out instead.', 409);
    }
    if (!['booked', 'checked_in'].includes(row.status)) {
      throw new AppError(`This booking is already ${row.status.replace('_', ' ')}.`, 409);
    }
    await db.run(conn, "UPDATE bookings SET status = 'cancelled', updated_at = ? WHERE id = ?", [D.nowStr(), id]);
    return row;
  });
  await audit.log({ userId: actor.id, action: 'booking_cancelled', entity: 'booking', entityId: id, ip });
  if (actor.id !== bk.user_id) {
    await notifications.create(bk.user_id, 'warning', 'Booking cancelled', 'A staff member cancelled one of your bookings.', '/my-bookings');
  }
  await notifyWaitlist(bk.seat_id, bk.start_time, bk.end_time);
  return getById(id);
}

async function checkIn(id, actor, ip = null, via = 'button') {
  await db.tx(async (conn) => {
    const bk = await lockBooking(conn, id);
    assertAccess(bk, actor);
    if (bk.status !== 'booked') throw new AppError(`This booking is ${bk.status.replace('_', ' ')}, so it cannot be checked in.`, 409);
    const S = await settingsService.getSettings(conn);
    const now = new Date();
    const st = D.parseDT(bk.start_time);
    if (!isStaff(actor)) {
      if (S.qr_checkin_mode === 'required' && via === 'button') throw new AppError('Please scan your QR code or enter your booking code to check in.', 409);
      if (S.qr_checkin_mode === 'off' && via === 'code') throw new AppError('QR/code check-in is turned off. Please use the Check in button.', 409);
      const opens = D.addMinutes(st, -S.checkin_early_minutes);
      const closes = D.addMinutes(st, S.grace_minutes);
      if (now < opens) throw new AppError(`Check-in opens at ${D.time12(opens)}.`, 409);
      if (now > closes) throw new AppError('The check-in window has closed for this booking.', 409);
    } else if (now > D.parseDT(bk.end_time)) {
      throw new AppError('This booking has already ended.', 409);
    }
    await db.run(conn, "UPDATE bookings SET status = 'checked_in', checked_in_at = ?, updated_at = ? WHERE id = ?", [D.nowStr(), D.nowStr(), id]);
  });
  await audit.log({ userId: actor.id, action: 'booking_checked_in', entity: 'booking', entityId: id, details: `via ${via}`, ip });
  const done = await getById(id);
  await attendance.onCheckIn(done);
  return done;
}

async function checkInByCode(code, actor, ip = null) {
  const clean = String(code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{6,12}$/.test(clean)) throw new AppError('Please enter a valid booking code.');
  const [row] = await db.query('SELECT id FROM bookings WHERE code = ?', [clean]);
  if (!row) throw new AppError('No booking found with that code.', 404);
  return checkIn(row.id, actor, ip, 'code');
}

async function checkOut(id, actor, ip = null) {
  const bk = await db.tx(async (conn) => {
    const row = await lockBooking(conn, id);
    assertAccess(row, actor);
    if (row.status !== 'checked_in') throw new AppError('Only a checked-in booking can be checked out.', 409);
    await db.run(conn, "UPDATE bookings SET status = 'completed', checked_out_at = ?, updated_at = ? WHERE id = ?", [D.nowStr(), D.nowStr(), id]);
    return row;
  });
  await audit.log({ userId: actor.id, action: 'booking_checked_out', entity: 'booking', entityId: id, ip });
  await notifyWaitlist(bk.seat_id, D.nowStr(), bk.end_time);
  const done = await getById(id);
  await attendance.onCheckOut(done);
  return done;
}

/** Extend by `extend_minutes` - only when the seat's next slot is free. */
async function extend(id, actor, ip = null) {
  await db.tx(async (conn) => {
    const S = await settingsService.getSettings(conn);
    const bk = await lockBooking(conn, id);
    assertAccess(bk, actor);
    if (!['booked', 'checked_in'].includes(bk.status)) throw new AppError('Only an upcoming or active booking can be extended.', 409);
    const en = D.parseDT(bk.end_time);
    if (en <= new Date()) throw new AppError('This booking has already ended.', 409);
    await db.run(conn, 'SELECT id FROM seats WHERE id = ? FOR UPDATE', [bk.seat_id]);

    const newEn = D.addMinutes(en, S.extend_minutes);
    const close = D.parseDT(`${D.fmtDate(en)} ${S.close_time}:00`);
    if (newEn > close && !isStaff(actor)) throw new AppError(`Bookings cannot run past closing time (${S.close_time}).`, 409);

    const enS = D.fmtDateTime(en);
    const newS = D.fmtDateTime(newEn);
    const seatClash = await db.run(
      conn,
      "SELECT id FROM bookings WHERE seat_id = ? AND id <> ? AND status IN ('booked','checked_in') AND start_time < ? AND end_time > ? LIMIT 1",
      [bk.seat_id, id, newS, enS],
    );
    if (seatClash.length) throw new AppError('The next slot for this seat is already booked, so it cannot be extended.', 409);

    if (!isStaff(actor)) {
      const userClash = await db.run(
        conn,
        "SELECT id FROM bookings WHERE user_id = ? AND id <> ? AND status IN ('booked','checked_in') AND start_time < ? AND end_time > ? LIMIT 1",
        [bk.user_id, id, newS, enS],
      );
      if (userClash.length) throw new AppError('You have another booking right after this one.', 409);
      const [{ mins }] = await db.run(
        conn,
        `SELECT COALESCE(SUM(TIMESTAMPDIFF(MINUTE, start_time, end_time)), 0) AS mins FROM bookings
          WHERE user_id = ? AND id <> ? AND DATE(start_time) = ? AND status IN ('booked','checked_in','completed')`,
        [bk.user_id, id, D.fmtDate(D.parseDT(bk.start_time))],
      );
      const total = Number(mins) + (newEn - D.parseDT(bk.start_time)) / 60000;
      if (total > S.max_hours_per_day * 60) throw new AppError(`That would exceed your ${S.max_hours_per_day}-hour daily limit.`, 409);
    }
    await db.run(conn, 'UPDATE bookings SET end_time = ?, updated_at = ? WHERE id = ?', [newS, D.nowStr(), id]);
  });
  await audit.log({ userId: actor.id, action: 'booking_extended', entity: 'booking', entityId: id, ip });
  return getById(id);
}

/* ------------------------------------------------------------------ queries */

/** A user's bookings split into upcoming / active / past. */
async function listForUser(userId) {
  const rows = await db.query(`${BASE_SELECT} WHERE b.user_id = ? ORDER BY b.start_time DESC LIMIT 200`, [userId]);
  const now = D.nowStr();
  const out = { upcoming: [], active: [], past: [] };
  for (const b of rows) {
    if (b.status === 'checked_in' || (b.status === 'booked' && b.start_time <= now && b.end_time > now)) out.active.push(b);
    else if (b.status === 'booked' && b.start_time > now) out.upcoming.push(b);
    else out.past.push(b);
  }
  out.upcoming.reverse(); // soonest first
  return out;
}

async function adminList({ q, status, date, page = 1, perPage = 15 }) {
  const where = [];
  const params = [];
  if (q) {
    const like = `%${q}%`;
    where.push('(u.name LIKE ? OR u.email LIKE ? OR b.code LIKE ? OR s.label LIKE ?)');
    params.push(like, like, like, like);
  }
  if (status) { where.push('b.status = ?'); params.push(status); }
  if (date) { where.push('DATE(b.start_time) = ?'); params.push(date); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ n }] = await db.query(`SELECT COUNT(*) AS n ${FROM_JOINS} ${w}`, params);
  const rows = await db.query(
    `${BASE_SELECT} ${w} ORDER BY b.start_time DESC, b.id DESC LIMIT ? OFFSET ?`,
    [...params, perPage, (page - 1) * perPage],
  );
  return { rows, total: n, pages: Math.max(Math.ceil(n / perPage), 1) };
}

/* ------------------------------------------------------------------ scheduled maintenance */

/** Auto-release: booked but not checked in within the grace period -> no_show + strike. */
async function processNoShows() {
  const S = await settingsService.getSettings();
  const now = new Date();
  const cutoff = D.fmtDateTime(D.addMinutes(now, -S.grace_minutes));
  const due = await db.query("SELECT id, user_id, seat_id, start_time, end_time FROM bookings WHERE status = 'booked' AND start_time < ?", [cutoff]);
  for (const b of due) {
    const res = await db.query("UPDATE bookings SET status = 'no_show', updated_at = ? WHERE id = ? AND status = 'booked'", [D.nowStr(), b.id]);
    if (!res.affectedRows) continue;
    await audit.log({ userId: null, action: 'auto_release', entity: 'booking', entityId: b.id, details: 'No check-in within grace period' });
    await penalties.addStrike(b.user_id, b.id, 'No-show: did not check in on time');
    await notifications.create(b.user_id, 'danger', 'Seat released', 'You did not check in in time, so your booking was cancelled and the seat released.', '/my-bookings');
    await notifyWaitlist(b.seat_id, b.start_time, b.end_time);
  }
  return due.length;
}

/** Overstay: booking ended but the student never checked out -> auto-complete + admin alert. */
async function processOverstays() {
  const now = D.nowStr();
  const rows = await db.query(
    `SELECT b.id, b.user_id, b.end_time, s.label, z.name AS zone_name, u.name AS user_name
       FROM bookings b JOIN seats s ON s.id = b.seat_id JOIN zones z ON z.id = s.zone_id JOIN users u ON u.id = b.user_id
      WHERE b.status = 'checked_in' AND b.end_time < ?`,
    [now],
  );
  for (const b of rows) {
    const res = await db.query("UPDATE bookings SET status = 'completed', checked_out_at = ?, updated_at = ? WHERE id = ? AND status = 'checked_in'", [b.end_time, now, b.id]);
    if (!res.affectedRows) continue;
    await audit.log({ userId: null, action: 'overstay_auto_complete', entity: 'booking', entityId: b.id });
    await attendance.onCheckOut({ id: b.id, user_id: b.user_id, start_time: b.end_time }, b.end_time);
    await notifications.notifyStaff('danger', 'Overstay alert', `${b.user_name} did not check out of ${b.zone_name} seat ${b.label} (ended ${D.dispTime(b.end_time)}).`, '/admin/bookings');
    await notifications.create(b.user_id, 'info', 'Booking ended', 'Your booking ended and was completed automatically. Please remember to check out next time.', '/my-bookings');
  }
  return rows.length;
}

/** 15-minute reminders before the slot, and a warning shortly before the seat is released. */
async function sendReminders() {
  const S = await settingsService.getSettings();
  const now = new Date();
  const nowS = D.fmtDateTime(now);

  const reminders = await db.query(
    `SELECT b.id, b.user_id, b.start_time, s.label, z.name AS zone_name
       FROM bookings b JOIN seats s ON s.id = b.seat_id JOIN zones z ON z.id = s.zone_id
      WHERE b.status = 'booked' AND b.reminder_sent = 0 AND b.start_time > ? AND b.start_time <= ?`,
    [nowS, D.fmtDateTime(D.addMinutes(now, 15))],
  );
  for (const b of reminders) {
    await db.query('UPDATE bookings SET reminder_sent = 1 WHERE id = ?', [b.id]);
    await notifications.create(b.user_id, 'warning', 'Your booking starts soon', `${b.zone_name}, seat ${b.label} at ${D.dispTime(b.start_time)}. Scan your QR code to check in.`, `/bookings/${b.id}/confirmation`);
  }

  const warnAfter = Math.max(S.grace_minutes - 5, 1); // warn when ~5 minutes remain
  const warnings = await db.query(
    `SELECT b.id, b.user_id, b.start_time, s.label
       FROM bookings b JOIN seats s ON s.id = b.seat_id
      WHERE b.status = 'booked' AND b.release_warned = 0 AND b.start_time <= ? AND b.start_time > ?`,
    [D.fmtDateTime(D.addMinutes(now, -warnAfter)), D.fmtDateTime(D.addMinutes(now, -S.grace_minutes))],
  );
  for (const b of warnings) {
    await db.query('UPDATE bookings SET release_warned = 1 WHERE id = ?', [b.id]);
    const releaseAt = D.addMinutes(D.parseDT(b.start_time), S.grace_minutes);
    await notifications.create(b.user_id, 'warning', 'Check in now', `Seat ${b.label} will be released at ${D.time12(releaseAt)} if you do not check in.`, `/bookings/${b.id}/confirmation`);
  }
  return reminders.length + warnings.length;
}

async function expireWaitlist() {
  await db.query("UPDATE waitlist SET status = 'cancelled' WHERE status IN ('waiting','notified') AND end_time <= ?", [D.nowStr()]);
}

module.exports = {
  create, getById, cancel, checkIn, checkInByCode, checkOut, extend, listForUser, adminList,
  joinWaitlist, notifyWaitlist, processNoShows, processOverstays, sendReminders, expireWaitlist,
};
