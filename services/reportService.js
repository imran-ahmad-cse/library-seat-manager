'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const settingsService = require('./settingsService');

const LIVE = "('booked','checked_in','completed')";

/** Numbers and chart data for the admin/staff dashboard. */
async function dashboardStats() {
  const S = await settingsService.getSettings();
  const now = D.nowStr();
  const today = D.todayStr();

  const [{ n: totalSeats }] = await db.query('SELECT COUNT(*) AS n FROM seats');
  const [{ n: capacity }] = await db.query("SELECT COUNT(*) AS n FROM seats WHERE status = 'active'");
  const [{ n: availableNow }] = await db.query(
    `SELECT COUNT(*) AS n FROM seats s WHERE s.status = 'active' AND NOT EXISTS (
       SELECT 1 FROM bookings b WHERE b.seat_id = s.id AND b.status IN ('booked','checked_in')
        AND b.start_time <= ? AND b.end_time > ?)`,
    [now, now],
  );
  const [{ n: occupiedNow }] = await db.query(
    "SELECT COUNT(DISTINCT seat_id) AS n FROM bookings WHERE status = 'checked_in' AND start_time <= ? AND end_time > ?",
    [now, now],
  );
  const [{ n: todayBookings }] = await db.query("SELECT COUNT(*) AS n FROM bookings WHERE DATE(start_time) = ? AND status <> 'cancelled'", [today]);
  const [{ n: noShowsToday }] = await db.query("SELECT COUNT(*) AS n FROM bookings WHERE DATE(start_time) = ? AND status = 'no_show'", [today]);

  // Hourly occupancy for today
  const rows = await db.query(`SELECT start_time, end_time FROM bookings WHERE DATE(start_time) = ? AND status IN ${LIVE}`, [today]);
  const openH = parseInt(S.open_time, 10);
  const closeH = parseInt(S.close_time, 10);
  const labels = [];
  const values = [];
  for (let h = openH; h < closeH; h += 1) {
    const hs = D.parseDT(`${today} ${D.pad(h)}:00:00`);
    const he = D.addMinutes(hs, 60);
    labels.push(`${D.pad(h)}:00`);
    values.push(rows.filter((r) => D.parseDT(r.start_time) < he && D.parseDT(r.end_time) > hs).length);
  }

  // Zone usage - last 30 days
  const since = D.fmtDateTime(D.addMinutes(new Date(), -30 * 24 * 60));
  const zones = await db.query(
    `SELECT z.name, COUNT(b.id) AS n FROM zones z
       LEFT JOIN seats s ON s.zone_id = z.id
       LEFT JOIN bookings b ON b.seat_id = s.id AND b.status IN ${LIVE} AND b.start_time >= ?
      GROUP BY z.id ORDER BY z.id`,
    [since],
  );

  return {
    cards: { totalSeats, capacity, availableNow, occupiedNow, todayBookings, noShowsToday },
    hourly: { labels, values },
    zones: { labels: zones.map((z) => z.name), values: zones.map((z) => z.n) },
  };
}

/** Peak hours, no-show rate per user, zone usage for a date range (inclusive). */
async function report(from, to) {
  const rows = await db.query(
    `SELECT b.id, b.code, b.start_time, b.end_time, b.status, b.checked_in_at, b.checked_out_at,
            u.id AS user_id, u.name AS user_name, u.email, s.label AS seat_label, z.name AS zone_name
       FROM bookings b JOIN users u ON u.id = b.user_id JOIN seats s ON s.id = b.seat_id JOIN zones z ON z.id = s.zone_id
      WHERE b.start_time BETWEEN ? AND ? ORDER BY b.start_time DESC`,
    [`${from} 00:00:00`, `${to} 23:59:59`],
  );

  const count = (st) => rows.filter((r) => r.status === st).length;
  const used = rows.filter((r) => ['booked', 'checked_in', 'completed'].includes(r.status));
  const summary = {
    total: rows.length,
    completed: count('completed'),
    cancelled: count('cancelled'),
    noShows: count('no_show'),
    noShowRate: rows.length ? Math.round((count('no_show') / rows.length) * 1000) / 10 : 0,
  };

  const peakValues = new Array(24).fill(0);
  for (const r of used) {
    const st = D.parseDT(r.start_time);
    const en = D.parseDT(r.end_time);
    for (let t = new Date(st.getFullYear(), st.getMonth(), st.getDate(), st.getHours()); t < en; t = D.addMinutes(t, 60)) {
      peakValues[t.getHours()] += 1;
    }
  }
  const top = peakValues
    .map((n, hour) => ({ hour: `${D.pad(hour)}:00`, count: n }))
    .filter((x) => x.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const perUser = new Map();
  for (const r of rows) {
    if (r.status === 'cancelled') continue;
    const u = perUser.get(r.user_id) || { name: r.user_name, email: r.email, total: 0, noShows: 0 };
    u.total += 1;
    if (r.status === 'no_show') u.noShows += 1;
    perUser.set(r.user_id, u);
  }
  const users = [...perUser.values()]
    .map((u) => ({ ...u, rate: Math.round((u.noShows / u.total) * 1000) / 10 }))
    .sort((a, b) => b.rate - a.rate || b.noShows - a.noShows || b.total - a.total)
    .slice(0, 20);

  const zoneMap = new Map();
  used.forEach((r) => zoneMap.set(r.zone_name, (zoneMap.get(r.zone_name) || 0) + 1));

  return {
    from, to, summary, rows,
    peak: { labels: peakValues.map((_, h) => `${D.pad(h)}:00`), values: peakValues, top },
    users,
    zones: { labels: [...zoneMap.keys()], values: [...zoneMap.values()] },
  };
}

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(rows) {
  const head = ['Booking code', 'Student', 'Email', 'Zone', 'Seat', 'Start', 'End', 'Status', 'Checked in', 'Checked out'];
  const lines = [head.map(csvCell).join(',')];
  rows.forEach((r) => lines.push([
    r.code, r.user_name, r.email, r.zone_name, r.seat_label, r.start_time, r.end_time, r.status, r.checked_in_at, r.checked_out_at,
  ].map(csvCell).join(',')));
  return `\uFEFF${lines.join('\r\n')}`;
}

module.exports = { dashboardStats, report, toCsv };
