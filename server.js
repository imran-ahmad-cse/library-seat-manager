'use strict';
require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);

const db = require('./config/db');
const { initDatabase } = require('./config/seed');
const csrf = require('./middleware/csrf');
const { wrap, notFound, errorHandler } = require('./middleware/errorHandler');
const notifications = require('./services/notificationService');
const fmt = require('./utils/viewHelpers');
const scheduler = require('./jobs/scheduler');

async function main() {
  if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.startsWith('change-this'))) {
    throw new Error('Set a strong SESSION_SECRET in .env before running in production.');
  }
  await initDatabase(); // creates the database/tables and demo data on first run

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", 'https://cdn.jsdelivr.net'],
        'style-src': ["'self'", 'https://cdn.jsdelivr.net', "'unsafe-inline'"],
        'font-src': ["'self'", 'https://cdn.jsdelivr.net', 'data:'],
        'img-src': ["'self'", 'data:'],
        'connect-src': ["'self'"],
        'upgrade-insecure-requests': null,
      },
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

  app.use(session({
    name: 'lsm.sid',
    secret: process.env.SESSION_SECRET || 'dev-only-secret',
    resave: false,
    saveUninitialized: true,
    store: new MySQLStore({ clearExpired: true, checkExpirationInterval: 900000, expiration: 7 * 24 * 3600 * 1000, createDatabaseTable: true }, db.pool),
    cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: 7 * 24 * 3600 * 1000 },
  }));
  app.use(csrf);

  // Per-request template locals: current user, flash messages, unread count, helpers.
  app.use(wrap(async (req, res, next) => {
    res.locals.libraryName = process.env.LIBRARY_NAME || 'Library';
    res.locals.fmt = fmt;
    res.locals.currentPath = req.path;
    res.locals.user = null;
    res.locals.unread = 0;
    res.locals.errors = {};
    res.locals.old = {};
    req.flash = (type, message) => {
      req.session.flash = req.session.flash || [];
      req.session.flash.push({ type, message });
    };
    const isPage = req.method === 'GET' && !req.path.startsWith('/api/');
    res.locals.flash = isPage ? (req.session.flash || []) : [];
    if (isPage) delete req.session.flash;

    if (req.session.user) {
      const [u] = await db.query('SELECT id, name, email, role, status FROM users WHERE id = ?', [req.session.user.id]);
      if (!u || u.status !== 'active') {
        return req.session.destroy(() => (req.path.startsWith('/api/')
          ? res.status(401).json({ success: false, message: 'Your session has ended.', data: null })
          : res.redirect('/login')));
      }
      req.session.user = { id: u.id, name: u.name, email: u.email, role: u.role };
      res.locals.user = u;
      res.locals.unread = await notifications.unreadCount(u.id);
    }
    return next();
  }));

  app.use('/', require('./routes/auth'));
  app.use('/api', require('./routes/api'));
  app.use('/admin', require('./routes/admin'));
  app.use('/', require('./routes/student'));

  app.use(notFound);
  app.use(errorHandler);

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`Library Seat Manager running on http://localhost:${port}`);
    scheduler.start();
  });
}

main().catch((err) => {
  console.error('\nStartup failed:', err.message);
  if (/ECONNREFUSED|ER_ACCESS_DENIED|ENOTFOUND|ER_BAD_DB/.test(`${err.code} ${err.message}`)) {
    console.error('Check that MySQL is running and that DB_HOST / DB_USER / DB_PASSWORD in .env are correct.');
  }
  process.exit(1);
});
