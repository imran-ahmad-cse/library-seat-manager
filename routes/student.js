'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { body } = require('express-validator');
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { requireLogin } = require('../middleware/auth');
const { wrap } = require('../middleware/errorHandler');
const { AppError, errorMap } = require('../utils/validators');
const { bookingQr } = require('../utils/qr');
const settingsService = require('../services/settingsService');
const seatService = require('../services/seatService');
const bookings = require('../services/bookingService');
const penalties = require('../services/penaltyService');
const notifications = require('../services/notificationService');
const audit = require('../services/auditService');

router.get('/', (req, res) => {
  if (!req.session.user) return res.redirect('/login');
  return res.redirect(req.session.user.role === 'student' ? '/dashboard' : '/admin');
});

router.get('/dashboard', requireLogin, wrap(async (req, res) => {
  const uid = req.session.user.id;
  const [mine, occupancy, ban, strikes, S] = await Promise.all([
    bookings.listForUser(uid), seatService.occupancySummary(), penalties.getActiveBan(uid), penalties.countStrikes(uid), settingsService.getSettings(),
  ]);
  res.render('dashboard', {
    title: 'Dashboard', mine, occupancy, ban, strikes, S,
    current: mine.active[0] || mine.upcoming[0] || null,
  });
}));

router.get('/seats', requireLogin, wrap(async (req, res) => {
  const [S, zones, ban] = await Promise.all([settingsService.getSettings(), seatService.listZones(), penalties.getActiveBan(req.session.user.id)]);
  const now = new Date();
  const maxDate = new Date();
  maxDate.setDate(maxDate.getDate() + S.max_advance_days);
  const config = {
    today: D.todayStr(),
    maxDate: D.fmtDate(maxDate),
    slots: S.slots,
    allowCustom: S.allow_custom,
    openHour: parseInt(S.open_time, 10),
    closeHour: parseInt(S.close_time, 10),
    nowHM: `${D.pad(now.getHours())}:${D.pad(now.getMinutes())}`,
    zones: zones.map((z) => ({ id: z.id, name: z.name, quiet: !!z.is_quiet, count: z.seat_count })),
  };
  res.render('seatmap', { title: 'Book a seat', config, ban, S });
}));

router.get('/bookings/:id/confirmation', requireLogin, wrap(async (req, res) => {
  if (!/^\d+$/.test(req.params.id)) throw new AppError('Booking not found.', 404);
  const booking = await bookings.getById(parseInt(req.params.id, 10));
  if (!booking) throw new AppError('Booking not found.', 404);
  const user = req.session.user;
  if (booking.user_id !== user.id && !['admin', 'staff'].includes(user.role)) throw new AppError('You do not have access to this booking.', 403);
  const [qr, S] = await Promise.all([bookingQr(booking.code), settingsService.getSettings()]);
  res.render('confirmation', { title: 'Booking confirmed', booking, qr, S });
}));

router.get('/my-bookings', requireLogin, wrap(async (req, res) => {
  const [mine, S] = await Promise.all([bookings.listForUser(req.session.user.id), settingsService.getSettings()]);
  res.render('my-bookings', { title: 'My bookings', mine, S });
}));

router.get('/notifications', requireLogin, wrap(async (req, res) => {
  const items = await notifications.list(req.session.user.id, 100);
  await notifications.markRead(req.session.user.id); // the list above still shows what was unread
  res.render('notifications', { title: 'Notifications', items });
}));

router.get('/checkin', requireLogin, (req, res) => {
  const code = String(req.query.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  res.render('checkin', { title: 'Check in', code });
});

/* ---------------------------------------------------------------- profile */

router.get('/profile', requireLogin, wrap(async (req, res) => {
  const [row] = await db.query('SELECT name, email, phone, student_id, role, created_at FROM users WHERE id = ?', [req.session.user.id]);
  res.render('profile', { title: 'My profile', profile: row, old: row, errors: {}, pwErrors: {} });
}));

router.post(
  '/profile',
  requireLogin,
  [
    body('name').trim().isLength({ min: 2, max: 100 }).withMessage('Enter your full name (2-100 characters).'),
    body('phone').trim().optional({ checkFalsy: true }).matches(/^[0-9+\-\s]{7,15}$/).withMessage('Enter a valid phone number (7-15 digits).'),
    body('student_id').trim().optional({ checkFalsy: true }).isLength({ max: 50 }).withMessage('Student ID is too long.'),
  ],
  wrap(async (req, res) => {
    const uid = req.session.user.id;
    const errors = errorMap(req);
    const phone = req.body.phone ? req.body.phone.trim() : null;
    if (!Object.keys(errors).length && phone) {
      const dup = await db.query('SELECT id FROM users WHERE phone = ? AND id <> ?', [phone, uid]);
      if (dup.length) errors.phone = 'That phone number is used by another account.';
    }
    const [row] = await db.query('SELECT name, email, phone, student_id, role, created_at FROM users WHERE id = ?', [uid]);
    if (Object.keys(errors).length) {
      return res.status(422).render('profile', { title: 'My profile', profile: row, old: req.body, errors, pwErrors: {} });
    }
    await db.query('UPDATE users SET name = ?, phone = ?, student_id = ?, updated_at = ? WHERE id = ?', [req.body.name.trim(), phone, req.body.student_id || null, D.nowStr(), uid]);
    await audit.log({ userId: uid, action: 'profile_updated', entity: 'user', entityId: uid, ip: req.ip });
    req.flash('success', 'Profile updated.');
    return res.redirect('/profile');
  }),
);

router.post(
  '/profile/password',
  requireLogin,
  [
    body('current').notEmpty().withMessage('Enter your current password.'),
    body('password').isLength({ min: 8 }).withMessage('New password must be at least 8 characters.')
      .matches(/[A-Za-z]/).withMessage('Password needs at least one letter.').matches(/\d/).withMessage('Password needs at least one number.'),
    body('confirm').custom((v, { req }) => v === req.body.password).withMessage('Passwords do not match.'),
  ],
  wrap(async (req, res) => {
    const uid = req.session.user.id;
    const pwErrors = errorMap(req);
    const [row] = await db.query('SELECT name, email, phone, student_id, role, created_at, password_hash FROM users WHERE id = ?', [uid]);
    if (!Object.keys(pwErrors).length && !(await bcrypt.compare(req.body.current, row.password_hash))) {
      pwErrors.current = 'Your current password is incorrect.';
    }
    if (Object.keys(pwErrors).length) {
      return res.status(422).render('profile', { title: 'My profile', profile: row, old: row, errors: {}, pwErrors });
    }
    await db.query('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [await bcrypt.hash(req.body.password, 10), D.nowStr(), uid]);
    await audit.log({ userId: uid, action: 'password_changed', entity: 'user', entityId: uid, ip: req.ip });
    req.flash('success', 'Password changed.');
    return res.redirect('/profile');
  }),
);

module.exports = router;
