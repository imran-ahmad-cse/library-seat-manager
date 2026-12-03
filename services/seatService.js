'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const audit = require('./auditService');

/* ------------------------------------------------------------------ reading */

async function listZones() {
  return db.query(
    `SELECT z.*, COUNT(s.id) AS seat_count
       FROM zones z LEFT JOIN seats s ON s.zone_id = z.id
      GROUP BY z.id ORDER BY z.id`,
  );
}

async function listAllSeats() {
  return db.query(
    `SELECT s.*, z.name AS zone_name FROM seats s JOIN zones z ON z.id = s.zone_id
      ORDER BY z.id, s.row_no, s.col_no, s.id`,
  );
}

/**
 * Every seat with its live status for the window [start, end):
 *   available | booked | reserved | blocked | mine
 * Occupant names are only included for staff (includeUser) so students never see each other's names.
 */
async function getSeatsWithStatus({ start, end, zoneId = null, userId = null, includeUser = false }) {
  const rows = await db.query(
    `SELECT s.id, s.zone_id, z.name AS zone_name, s.label, s.row_no, s.col_no,
            s.has_socket, s.near_window, s.is_quiet, s.status AS seat_status, s.status_reason,
            b.id AS booking_id, b.user_id AS booking_user_id, b.status AS booking_status,
            bu.name AS booking_user_name
       FROM seats s
       JOIN zones z ON z.id = s.zone_id
       LEFT JOIN bookings b ON b.seat_id = s.id AND b.status IN ('booked','checked_in')
                           AND b.start_time < ? AND b.end_time > ?
       LEFT JOIN users bu ON bu.id = b.user_id
      WHERE (? IS NULL OR s.zone_id = ?)
      ORDER BY z.id, s.row_no, s.col_no, s.id`,
    [end, start, zoneId, zoneId],
  );

  const bySeat = new Map();
  for (const r of rows) {
    let seat = bySeat.get(r.id);
    if (!seat) {
      seat = {
        id: r.id,
        zone_id: r.zone_id,
        zone_name: r.zone_name,
        label: r.label,
        row_no: r.row_no,
        col_no: r.col_no,
        socket: !!r.has_socket,
        window: !!r.near_window,
        quiet: !!r.is_quiet,
        reason: r.status_reason || null,
        status: 'available',
      };
      if (r.seat_status === 'blocked') seat.status = 'blocked';
      else if (r.seat_status === 'reserved') seat.status = 'reserved';
      bySeat.set(r.id, seat);
    }
    if (r.booking_id && seat.status !== 'blocked') {
      if (userId && r.booking_user_id === userId) {
        seat.status = 'mine';
        seat.booking_id = r.booking_id;
      } else if (seat.status !== 'mine') {
        seat.status = 'booked';
      }
      if (includeUser) {
        seat.occupant = r.booking_user_name;
        seat.checked_in = r.booking_status === 'checked_in';
        seat.booking_id = r.booking_id;
      }
    }
  }
  return [...bySeat.values()];
}

function summarize(seats) {
  const summary = { available: 0, booked: 0, reserved: 0, blocked: 0, mine: 0, total: seats.length };
  seats.forEach((s) => { summary[s.status] += 1; });
  return summary;
}

/** How full is the library right now? Used on the student dashboard. */
async function occupancySummary() {
  const now = D.nowStr();
  const [{ total }] = await db.query("SELECT COUNT(*) AS total FROM seats WHERE status = 'active'");
  const [{ busy }] = await db.query(
    `SELECT COUNT(DISTINCT b.seat_id) AS busy FROM bookings b JOIN seats s ON s.id = b.seat_id
      WHERE s.status = 'active' AND b.status IN ('booked','checked_in') AND b.start_time <= ? AND b.end_time > ?`,
    [now, now],
  );
  const pct = total ? Math.round((busy / total) * 100) : 0;
  return { total, busy, free: Math.max(total - busy, 0), pct };
}

/* ------------------------------------------------------------------ layout editing */

function cleanName(name, max = 80) {
  const n = String(name || '').trim();
  if (n.length < 2 || n.length > max) throw new AppError(`Name must be 2-${max} characters.`);
  return n;
}

async function createZone({ name, description, is_quiet }, actorId, ip) {
  try {
    const res = await db.query(
      'INSERT INTO zones (name, description, is_quiet, created_at) VALUES (?,?,?,?)',
      [cleanName(name), String(description || '').trim().slice(0, 255) || null, is_quiet ? 1 : 0, D.nowStr()],
    );
    await audit.log({ userId: actorId, action: 'zone_created', entity: 'zone', entityId: res.insertId, details: name, ip });
    return res.insertId;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new AppError('A zone with that name already exists.', 409);
    throw err;
  }
}

async function updateZone(id, { name, description, is_quiet }, actorId, ip) {
  try {
    const res = await db.query(
      'UPDATE zones SET name = ?, description = ?, is_quiet = ? WHERE id = ?',
      [cleanName(name), String(description || '').trim().slice(0, 255) || null, is_quiet ? 1 : 0, id],
    );
    if (!res.affectedRows) throw new AppError('Zone not found.', 404);
    await audit.log({ userId: actorId, action: 'zone_updated', entity: 'zone', entityId: id, details: name, ip });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw new AppError('A zone with that name already exists.', 409);
    throw err;
  }
}

async function deleteZone(id, actorId, ip) {
  try {
    const res = await db.query('DELETE FROM zones WHERE id = ?', [id]);
    if (!res.affectedRows) throw new AppError('Zone not found.', 404);
    await audit.log({ userId: actorId, action: 'zone_deleted', entity: 'zone', entityId: id, ip });
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.errno === 1451) {
      throw new AppError('This zone has booking history, so it cannot be deleted. Block its seats instead.', 409);
    }
    throw err;
  }
}

/**
 * Add rows x cols seats. Row letters start at `startLetter` and continue through the alphabet:
 * startLetter "A", rows 2, cols 3 -> A1 A2 A3 / B1 B2 B3. Existing labels are skipped.
 */
async function bulkAddSeats(zoneId, opts, actorId, ip) {
  const rows = parseInt(opts.rows, 10);
  const cols = parseInt(opts.cols, 10);
  const letter = String(opts.startLetter || 'A').trim().toUpperCase();
  if (!/^[A-Z]$/.test(letter)) throw new AppError('Label prefix must be a single letter A-Z.');
  if (!(rows >= 1 && rows <= 26 && cols >= 1 && cols <= 30)) throw new AppError('Rows must be 1-26 and columns 1-30.');
  const first = letter.charCodeAt(0) - 65;
  if (first + rows > 26) throw new AppError(`Starting at ${letter}, you can add at most ${26 - first} rows.`);
  const [zone] = await db.query('SELECT id FROM zones WHERE id = ?', [zoneId]);
  if (!zone) throw new AppError('Zone not found.', 404);

  const now = D.nowStr();
  const values = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 1; c <= cols; c += 1) {
      const edge = c === 1 || c === cols;
      values.push([
        zoneId, `${String.fromCharCode(65 + first + r)}${c}`, first + r, c,
        opts.has_socket ? 1 : 0, opts.window_edges && edge ? 1 : 0, opts.is_quiet ? 1 : 0, 'active', now,
      ]);
    }
  }
  const res = await db.query(
    'INSERT IGNORE INTO seats (zone_id, label, row_no, col_no, has_socket, near_window, is_quiet, status, created_at) VALUES ?',
    [values],
  );
  await audit.log({ userId: actorId, action: 'seats_added', entity: 'zone', entityId: zoneId, details: `${res.affectedRows} seats`, ip });
  return res.affectedRows;
}

/** Update features and status (active | blocked | reserved) of one seat. */
async function updateSeat(id, { has_socket, near_window, is_quiet, status, reason }, actorId, ip) {
  if (!['active', 'blocked', 'reserved'].includes(status)) throw new AppError('Invalid seat status.');
  const note = String(reason || '').trim().slice(0, 255);
  if (status !== 'active' && !note) throw new AppError('Please give a reason when blocking or reserving a seat.');
  const res = await db.query(
    'UPDATE seats SET has_socket = ?, near_window = ?, is_quiet = ?, status = ?, status_reason = ? WHERE id = ?',
    [has_socket ? 1 : 0, near_window ? 1 : 0, is_quiet ? 1 : 0, status, status === 'active' ? null : note, id],
  );
  if (!res.affectedRows) throw new AppError('Seat not found.', 404);
  await audit.log({ userId: actorId, action: 'seat_updated', entity: 'seat', entityId: id, details: `status=${status}`, ip });

  let upcoming = 0;
  if (status !== 'active') {
    const [row] = await db.query(
      "SELECT COUNT(*) AS n FROM bookings WHERE seat_id = ? AND status IN ('booked','checked_in') AND end_time > ?",
      [id, D.nowStr()],
    );
    upcoming = row.n;
  }
  return { upcoming };
}

async function deleteSeat(id, actorId, ip) {
  try {
    const res = await db.query('DELETE FROM seats WHERE id = ?', [id]);
    if (!res.affectedRows) throw new AppError('Seat not found.', 404);
    await audit.log({ userId: actorId, action: 'seat_deleted', entity: 'seat', entityId: id, ip });
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.errno === 1451) {
      throw new AppError('This seat has booking history, so it cannot be deleted. Block it instead.', 409);
    }
    throw err;
  }
}

module.exports = {
  listZones, listAllSeats, getSeatsWithStatus, summarize, occupancySummary,
  createZone, updateZone, deleteZone, bulkAddSeats, updateSeat, deleteSeat,
};
