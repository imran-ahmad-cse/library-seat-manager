'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { body } = require('express-validator');
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { wrap } = require('../middleware/errorHandler');
const { requireGuest } = require('../middleware/auth');
const { errorMap } = require('../utils/validators');
const settingsService = require('../services/settingsService');
const notifications = require('../services/notificationService');
const audit = require('../services/auditService');
const { homeFor } = require('../utils/menu');

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    req.flash('danger', 'Too many login attempts. Please wait 15 minutes and try again.');
    res.redirect('/login');
  },
});

router.get('/login', requireGuest, (req, res) => res.render('login', { title: 'Log in' }));

router.post(
  '/login',
  requireGuest,
  loginLimiter,
  [body('identifier').trim().notEmpty().withMessage('Enter your email or phone number.'), body('password').notEmpty().withMessage('Enter your password.')],
  wrap(async (req, res, next) => {
    const errors = errorMap(req);
    const old = { identifier: req.body.identifier || '' };
    if (Object.keys(errors).length) return res.status(422).render('login', { title: 'Log in', errors, old });

    const id = req.body.identifier.trim();
    const [user] = await db.query('SELECT * FROM users WHERE email = ? OR phone = ? LIMIT 1', [id.toLowerCase(), id]);
    const valid = user && (await bcrypt.compare(req.body.password, user.password_hash));
    if (!valid) {
      return res.status(401).render('login', { title: 'Log in', errors: { form: 'Incorrect email/phone or password.' }, old });
    }
    if (user.status === 'pending') {
      return res.status(403).render('login', { title: 'Log in', errors: { form: 'Your account is waiting for approval by the library team.' }, old });
    }
    if (user.status === 'suspended') {
      return res.status(403).render('login', { title: 'Log in', errors: { form: 'Your account is suspended. Please contact the library desk.' }, old });
    }

    const back = req.session.returnTo;
    return req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = { id: user.id, name: user.name, email: user.email, role: user.role };
      const safe = typeof back === 'string' && back.startsWith('/') && !back.startsWith('//') && !back.startsWith('/api/');
      const dest = safe ? back : homeFor(user.role);
      audit.log({ userId: user.id, action: 'login', entity: 'user', entityId: user.id, ip: req.ip });
      return req.session.save(() => res.redirect(dest));
    });
  }),
);

router.get('/register', requireGuest, (req, res) => res.render('register', { title: 'Create account' }));

router.post(
  '/register',
  requireGuest,
  [
    body('name').trim().isLength({ min: 2, max: 100 }).withMessage('Enter your full name (2-100 characters).'),
    body('email').trim().toLowerCase().isEmail().withMessage('Enter a valid email address.').isLength({ max: 150 }),
    body('phone').trim().optional({ checkFalsy: true }).matches(/^[0-9+\-\s]{7,15}$/).withMessage('Enter a valid phone number (7-15 digits).'),
    body('student_id').trim().optional({ checkFalsy: true }).isLength({ max: 50 }).withMessage('Student ID is too long.'),
    body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters.')
      .matches(/[A-Za-z]/).withMessage('Password needs at least one letter.').matches(/\d/).withMessage('Password needs at least one number.'),
    body('confirm').custom((v, { req }) => v === req.body.password).withMessage('Passwords do not match.'),
  ],
  wrap(async (req, res) => {
    const errors = errorMap(req);
    const old = { name: req.body.name, email: req.body.email, phone: req.body.phone, student_id: req.body.student_id };
    if (!Object.keys(errors).length) {
      const phone = req.body.phone ? req.body.phone.trim() : null;
      const dup = await db.query('SELECT email, phone FROM users WHERE email = ? OR (phone IS NOT NULL AND phone = ?)', [req.body.email, phone]);
      if (dup.some((d) => d.email === req.body.email)) errors.email = 'An account with this email already exists.';
      if (phone && dup.some((d) => d.phone === phone)) errors.phone = 'An account with this phone number already exists.';
    }
    if (Object.keys(errors).length) return res.status(422).render('register', { title: 'Create account', errors, old });

    const S = await settingsService.getSettings();
    const status = S.require_approval ? 'pending' : 'active';
    const now = D.nowStr();
    const result = await db.query(
      "INSERT INTO users (name, email, phone, student_id, password_hash, role, status, created_at, updated_at) VALUES (?,?,?,?,?, 'student', ?, ?, ?)",
      [req.body.name.trim(), req.body.email, req.body.phone ? req.body.phone.trim() : null, req.body.student_id || null, await bcrypt.hash(req.body.password, 10), status, now, now],
    );
    await db.query('UPDATE users SET member_no = ? WHERE id = ?', [`LIB-${String(result.insertId).padStart(5, '0')}`, result.insertId]);
    await audit.log({ userId: result.insertId, action: 'register', entity: 'user', entityId: result.insertId, ip: req.ip });
    if (status === 'pending') {
      await notifications.notifyStaff('info', 'New sign-up awaiting approval', `${req.body.name.trim()} registered and needs approval.`, '/admin/users');
      req.flash('info', 'Account created. You can log in once the library team approves it.');
    } else {
      req.flash('success', 'Account created. You can log in now.');
    }
    return res.redirect('/login');
  }),
);

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

module.exports = router;
