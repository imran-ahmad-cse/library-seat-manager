'use strict';
// Admin + staff pages. Mounted at /admin. Staff can only use: dashboard, bookings, occupancy.
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { AppError } = require('../utils/validators');
const settingsService = require('../services/settingsService');
const seatService = require('../services/seatService');
const bookings = require('../services/bookingService');
const penalties = require('../services/penaltyService');
const reports = require('../services/reportService');
const notifications = require('../services/notificationService');
const audit = require('../services/auditService');

const staffUp = [requireLogin, requireRole('admin', 'staff')];
const adminOnly = [requireLogin, requireRole('admin')];
const flag = (v) => v === 'on' || v === '1' || v === 'true';
const intParam = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Invalid id.', 404); return parseInt(v, 10); };

/** Run an action, flash success/error, then redirect back (used by all form posts below). */
const action = (redirectTo, fn) => wrap(async (req, res) => {
  try {
    const msg = await fn(req, res);
    if (msg) req.flash('success', msg);
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('danger', err.message);
  }
  res.redirect(typeof redirectTo === 'function' ? redirectTo(req) : redirectTo);
});

/* ------------------------------------------------------------------ dashboard + occupancy (staff & admin) */

router.get('/', ...staffUp, wrap(async (req, res) => {
  res.render('admin/dashboard', { title: 'Dashboard', stats: await reports.dashboardStats() });
}));

router.get('/occupancy', ...staffUp, wrap(async (req, res) => {
  const now = new Date();
  const seats = await seatService.getSeatsWithStatus({
    start: D.fmtDateTime(now), end: D.fmtDateTime(D.addMinutes(now, 1)), userId: null, includeUser: true,
  });
  const zones = await seatService.listZones();
  res.render('admin/occupancy', { title: 'Live occupancy', seats, zones, summary: seatService.summarize(seats) });
}));

/* ------------------------------------------------------------------ bookings (staff & admin) */

router.get('/bookings', ...staffUp, wrap(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const q = String(req.query.q || '').trim().slice(0, 60);
  const status = ['booked', 'checked_in', 'completed', 'cancelled', 'no_show'].includes(req.query.status) ? req.query.status : '';
  const date = D.isValidDate(req.query.date) ? req.query.date : '';
  const [list, seats, S] = await Promise.all([
    bookings.adminList({ q, status, date, page }), seatService.listAllSeats(), settingsService.getSettings(),
  ]);
  const qs = new URLSearchParams({ q, status, date }).toString();
  res.render('admin/bookings', {
    title: 'Bookings', ...list, page, q, status, date, qs, seats, S, today: D.todayStr(),
  });
}));

router.post('/bookings', ...staffUp, action('/admin/bookings', async (req) => {
  const ref = String(req.body.user || '').trim();
  if (!ref) throw new AppError('Enter the student email, phone or ID.');
  const [user] = await db.query(
    "SELECT id, name FROM users WHERE (email = ? OR phone = ? OR student_id = ?) AND status = 'active' LIMIT 1",
    [ref.toLowerCase(), ref, ref],
  );
  if (!user) throw new AppError('No active user matches that email, phone or student ID.', 404);
  if (!D.isValidDate(req.body.date) || !/^\d{2}:\d{2}$/.test(req.body.start_time) || !/^\d{2}:\d{2}$/.test(req.body.end_time)) {
    throw new AppError('Choose a valid date, start time and end time.');
  }
  const b = await bookings.create({
    userId: user.id,
    seatId: intParam(req.body.seat_id),
    start: `${req.body.date} ${req.body.start_time}:00`,
    end: `${req.body.date} ${req.body.end_time}:00`,
    override: flag(req.body.override),
    actorId: req.session.user.id,
    ip: req.ip,
  });
  return `Booked seat ${b.seat_label} for ${user.name}.`;
}));

/* ------------------------------------------------------------------ layout (admin) */

router.get('/layout', ...adminOnly, wrap(async (req, res) => {
  const [zones, seats] = await Promise.all([seatService.listZones(), seatService.listAllSeats()]);
  res.render('admin/layout', { title: 'Seat layout', zones, seats });
}));

router.post('/zones', ...adminOnly, action('/admin/layout', async (req) => {
  await seatService.createZone({ name: req.body.name, description: req.body.description, is_quiet: flag(req.body.is_quiet) }, req.session.user.id, req.ip);
  return 'Zone created. Now add some seats to it.';
}));

router.post('/zones/:id/update', ...adminOnly, action('/admin/layout', async (req) => {
  await seatService.updateZone(intParam(req.params.id), { name: req.body.name, description: req.body.description, is_quiet: flag(req.body.is_quiet) }, req.session.user.id, req.ip);
  return 'Zone updated.';
}));

router.post('/zones/:id/delete', ...adminOnly, action('/admin/layout', async (req) => {
  await seatService.deleteZone(intParam(req.params.id), req.session.user.id, req.ip);
  return 'Zone deleted.';
}));

router.post('/zones/:id/seats', ...adminOnly, action('/admin/layout', async (req) => {
  const added = await seatService.bulkAddSeats(intParam(req.params.id), {
    startLetter: req.body.start_letter, rows: req.body.rows, cols: req.body.cols,
    has_socket: flag(req.body.has_socket), window_edges: flag(req.body.window_edges), is_quiet: flag(req.body.is_quiet),
  }, req.session.user.id, req.ip);
  return added ? `${added} seat${added === 1 ? '' : 's'} added.` : 'No new seats were added (those labels already exist).';
}));

router.post('/seats/:id/update', ...adminOnly, wrap(async (req, res) => {
  try {
    const { upcoming } = await seatService.updateSeat(intParam(req.params.id), {
      has_socket: flag(req.body.has_socket), near_window: flag(req.body.near_window), is_quiet: flag(req.body.is_quiet),
      status: req.body.status, reason: req.body.reason,
    }, req.session.user.id, req.ip);
    req.flash('success', 'Seat updated.');
    if (upcoming) req.flash('warning', `${upcoming} upcoming booking${upcoming === 1 ? '' : 's'} on this seat still ${upcoming === 1 ? 'exists' : 'exist'}. Cancel ${upcoming === 1 ? 'it' : 'them'} from the Bookings page if needed.`);
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('danger', err.message);
  }
  res.redirect('/admin/layout');
}));

router.post('/seats/:id/delete', ...adminOnly, action('/admin/layout', async (req) => {
  await seatService.deleteSeat(intParam(req.params.id), req.session.user.id, req.ip);
  return 'Seat deleted.';
}));

/* ------------------------------------------------------------------ users (admin) */

router.get('/users', ...adminOnly, wrap(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const perPage = 15;
  const q = String(req.query.q || '').trim().slice(0, 60);
  const like = `%${q}%`;
  const where = q ? 'WHERE u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ? OR u.student_id LIKE ?' : '';
  const params = q ? [like, like, like, like] : [];
  const [{ n }] = await db.query(`SELECT COUNT(*) AS n FROM users u ${where}`, params);
  const users = await db.query(
    `SELECT u.*, (SELECT COUNT(*) FROM penalties p WHERE p.user_id = u.id AND p.is_active = 1 AND (p.type = 'strike' OR p.expires_at > ?)) AS penalty_count
       FROM users u ${where} ORDER BY (u.status = 'pending') DESC, u.created_at DESC LIMIT ? OFFSET ?`,
    [D.nowStr(), ...params, perPage, (page - 1) * perPage],
  );
  res.render('admin/users', { title: 'Users', users, q, page, pages: Math.max(Math.ceil(n / perPage), 1), qs: new URLSearchParams({ q }).toString(), total: n });
}));

router.post('/users/create', ...adminOnly, action('/admin/users', async (req) => {
  const b = req.body;
  const name = String(b.name || '').trim(); const email = String(b.email || '').trim().toLowerCase();
  if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('Enter a name and a valid email.');
  if (!['student', 'staff', 'mentor', 'admin'].includes(b.role)) throw new AppError('Choose a role.');
  if (String(b.password || '').length < 8) throw new AppError('The temporary password must be at least 8 characters.');
  const now = D.nowStr();
  try {
    const r = await db.query("INSERT INTO users (name, email, password_hash, role, status, must_change_password, created_at, updated_at) VALUES (?,?,?,?, 'active', 1, ?, ?)", [name, email, await bcrypt.hash(b.password, 10), b.role, now, now]);
    await db.query('UPDATE users SET member_no = ? WHERE id = ?', [`LIB-${String(r.insertId).padStart(5, '0')}`, r.insertId]);
    await audit.log({ userId: req.session.user.id, action: 'user_created', entity: 'user', entityId: r.insertId, details: b.role, ip: req.ip });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new AppError('A user with that email already exists.', 409); throw e; }
  return `Account created for ${name}. They must change the temporary password at first login.`;
}));

router.post('/users/:id', ...adminOnly, wrap(async (req, res) => {
  const id = intParam(req.params.id);
  const me = req.session.user;
  const back = `/admin/users?${new URLSearchParams({ q: String(req.body.q || ''), page: String(req.body.page || 1) })}`;
  try {
    const [target] = await db.query('SELECT id, name, role FROM users WHERE id = ?', [id]);
    if (!target) throw new AppError('User not found.', 404);
    const act = req.body.action;
    if (id === me.id && ['suspend', 'role'].includes(act)) throw new AppError('You cannot suspend or change the role of your own account.', 409);
    let msg;
    if (act === 'approve' || act === 'activate') {
      await db.query("UPDATE users SET status = 'active', updated_at = ? WHERE id = ?", [D.nowStr(), id]);
      if (act === 'approve') await notifications.create(id, 'success', 'Account approved', 'Your account is active. You can now book seats.', '/seats');
      msg = `${target.name} is now active.`;
    } else if (act === 'suspend') {
      await db.query("UPDATE users SET status = 'suspended', updated_at = ? WHERE id = ?", [D.nowStr(), id]);
      msg = `${target.name} was suspended.`;
    } else if (act === 'role') {
      if (!['student', 'staff', 'mentor', 'admin'].includes(req.body.role)) throw new AppError('Invalid role.');
      await db.query('UPDATE users SET role = ?, updated_at = ? WHERE id = ?', [req.body.role, D.nowStr(), id]);
      msg = `${target.name} is now ${req.body.role}.`;
    } else if (act === 'reset_penalties') {
      await penalties.resetUser(id, me.id, req.ip);
      msg = `Penalties cleared for ${target.name}.`;
    } else {
      throw new AppError('Unknown action.');
    }
    await audit.log({ userId: me.id, action: `user_${act}`, entity: 'user', entityId: id, ip: req.ip });
    req.flash('success', msg);
  } catch (err) {
    if (!err.expose) throw err;
    req.flash('danger', err.message);
  }
  res.redirect(back);
}));

/* ------------------------------------------------------------------ penalties (admin) */

router.get('/penalties', ...adminOnly, wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  res.render('admin/penalties', { title: 'Penalties', list: await penalties.listActive(), S });
}));

router.post('/penalties/:id/remove', ...adminOnly, action('/admin/penalties', async (req) => {
  await penalties.removePenalty(intParam(req.params.id), req.session.user.id, req.ip);
  return 'Penalty removed.';
}));

/* ------------------------------------------------------------------ reports (admin) */

function range(req) {
  const to = D.isValidDate(req.query.to) ? req.query.to : D.todayStr();
  const from = D.isValidDate(req.query.from) ? req.query.from : D.fmtDate(D.addMinutes(new Date(), -6 * 24 * 60));
  if (from > to) throw new AppError('The start date must be before the end date.');
  return { from, to };
}

router.get('/reports', ...adminOnly, wrap(async (req, res) => {
  const { from, to } = range(req);
  res.render('admin/reports', { title: 'Reports', report: await reports.report(from, to), from, to });
}));

router.get('/reports/export.csv', ...adminOnly, wrap(async (req, res) => {
  const { from, to } = range(req);
  const data = await reports.report(from, to);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bookings_${from}_to_${to}.csv"`);
  res.send(reports.toCsv(data.rows));
}));

/* ------------------------------------------------------------------ settings (admin) */

const arr = (v) => (Array.isArray(v) ? v : (v === undefined ? [] : [v]));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

router.get('/settings', ...adminOnly, wrap(async (req, res) => {
  res.render('admin/settings', { title: 'Settings', S: await settingsService.getSettings(), FIELDS: settingsService.FIELDS });
}));

router.post('/settings', ...adminOnly, action('/admin/settings', async (req) => {
  const b = req.body;
  const out = {};
  for (const f of settingsService.FIELDS) {
    const v = b[f.key];
    if (f.type === 'bool') out[f.key] = v === 'on' || v === '1' ? '1' : '0';
    else if (f.type === 'int') {
      const n = parseInt(v, 10);
      if (!(n >= f.min && n <= f.max)) throw new AppError(`${f.label} must be between ${f.min} and ${f.max}.`);
      out[f.key] = String(n);
    } else if (f.type === 'time') {
      if (!HHMM.test(v || '')) throw new AppError(`${f.label} must be a time like 06:00.`);
      out[f.key] = v;
    } else if (f.type === 'select') {
      if (!f.options.includes(v)) throw new AppError(`Choose a valid option for ${f.label}.`);
      out[f.key] = v;
    } else out[f.key] = String(v || '').trim().slice(0, f.key === 'chat_blocked_words' ? 500 : 120);
  }
  if (out.open_time >= out.close_time) throw new AppError('Opening time must be earlier than closing time.');
  const names = arr(b.slot_name); const starts = arr(b.slot_start); const ends = arr(b.slot_end);
  const slots = []; const used = new Set();
  names.forEach((nm, i) => {
    const name = String(nm || '').trim();
    if (!name && !starts[i] && !ends[i]) return;
    if (!name || name.length > 30) throw new AppError('Each time slot needs a name (up to 30 characters).');
    if (!HHMM.test(starts[i]) || !HHMM.test(ends[i]) || starts[i] >= ends[i]) throw new AppError(`Slot "${name}" needs a start time earlier than its end time.`);
    if (starts[i] < out.open_time || ends[i] > out.close_time) throw new AppError(`Slot "${name}" must fall within library hours.`);
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `slot-${i + 1}`;
    if (id === 'custom') id = 'custom-slot';
    while (used.has(id)) id += '-x';
    used.add(id);
    slots.push({ id, name, start: starts[i], end: ends[i] });
  });
  if (!slots.length && out.allow_custom !== '1') throw new AppError('Add at least one time slot or allow custom time ranges.');
  await settingsService.saveSettings({ ...out, slots: JSON.stringify(slots) });
  await audit.log({ userId: req.session.user.id, action: 'settings_updated', entity: 'settings', ip: req.ip });
  return 'Settings saved.';
}));

module.exports = router;
