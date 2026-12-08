'use strict';
require('dotenv').config();
const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const { Server } = require('socket.io');

const db = require('./config/db');
const { initDatabase } = require('./config/seed');
const csrf = require('./middleware/csrf');
const { wrap, notFound, errorHandler } = require('./middleware/errorHandler');
const notifications = require('./services/notificationService');
const badgeService = require('./services/badgeService');
const noticeService = require('./services/noticeService');
const fmt = require('./utils/viewHelpers');
const { menuFor } = require('./utils/menu');
const scheduler = require('./jobs/scheduler');

/** Pick the menu item whose link best matches the current path (longest match wins). */
function pickActive(items, p) {
  let best = null;
  items.forEach((i) => {
    const hit = i.exact ? p === i.href : (p === i.href || p.startsWith(`${i.href}/`));
    if (hit && (!best || i.href.length > best.href.length)) best = i;
  });
  return best ? best.key : '';
}

async function main() {
  if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.startsWith('change-this'))) {
    throw new Error('Set a strong SESSION_SECRET in .env before running in production.');
  }
  await initDatabase(); // creates the database/tables and demo data on first run

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

  let wsOrigins = [];
  try { const u = new URL(process.env.BASE_URL || 'http://localhost:3000'); wsOrigins = [`ws://${u.host}`, `wss://${u.host}`]; } catch (_) { /* ignore */ }

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'", 'https://cdn.jsdelivr.net'],
        'style-src': ["'self'", 'https://cdn.jsdelivr.net', "'unsafe-inline'"],
        'font-src': ["'self'", 'https://cdn.jsdelivr.net', 'data:'],
        'img-src': ["'self'", 'data:', 'blob:'],
        'connect-src': ["'self'", ...wsOrigins],
        'upgrade-insecure-requests': null,
      },
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

  const sessionMiddleware = session({
    name: 'lsm.sid',
    secret: process.env.SESSION_SECRET || 'dev-only-secret',
    resave: false,
    saveUninitialized: true,
    store: new MySQLStore({ clearExpired: true, checkExpirationInterval: 900000, expiration: 7 * 24 * 3600 * 1000, createDatabaseTable: true }, db.pool),
    cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: 7 * 24 * 3600 * 1000 },
  });
  app.use(sessionMiddleware);
  app.use(csrf);

  // Per-request template locals: current user, flash, menu, badges, urgent notice.
  const FIRST_LOGIN_OK = ['/profile', '/profile/password', '/logout'];
  app.use(wrap(async (req, res, next) => {
    res.locals.libraryName = process.env.LIBRARY_NAME || 'Library';
    res.locals.fmt = fmt;
    res.locals.currentPath = req.path;
    res.locals.user = null;
    res.locals.unread = 0;
    res.locals.errors = {};
    res.locals.old = {};
    res.locals.menu = { bar: [], more: [], all: [] };
    res.locals.badges = {};
    res.locals.activeKey = '';
    res.locals.urgent = null;
    req.flash = (type, message) => {
      req.session.flash = req.session.flash || [];
      req.session.flash.push({ type, message });
    };
    const isApi = req.path.startsWith('/api/') || req.path.startsWith('/uploads/') || req.path.startsWith('/socket.io');
    const isPage = req.method === 'GET' && !isApi;
    res.locals.flash = isPage ? (req.session.flash || []) : [];
    if (isPage) delete req.session.flash;

    if (req.session.user) {
      const [u] = await db.query('SELECT id, name, email, role, status, must_change_password, chat_rules_at FROM users WHERE id = ?', [req.session.user.id]);
      if (!u || u.status !== 'active') {
        return req.session.destroy(() => (isApi
          ? res.status(401).json({ success: false, message: 'Your session has ended.', data: null })
          : res.redirect('/login')));
      }
      req.session.user = { id: u.id, name: u.name, email: u.email, role: u.role };
      res.locals.user = u;
      if (u.must_change_password && isPage && !FIRST_LOGIN_OK.includes(req.path)) {
        req.flash('warning', 'For your safety, please change the temporary password before continuing.');
        return res.redirect('/profile?first=1');
      }
      if (!isApi) {
        res.locals.unread = await notifications.unreadCount(u.id);
        res.locals.menu = menuFor(u.role);
        res.locals.badges = await badgeService.counts(u);
        res.locals.activeKey = pickActive(res.locals.menu.all, req.path);
        if (isPage && ['student', 'mentor'].includes(u.role)) res.locals.urgent = await noticeService.urgentUnread(u);
      }
    }
    return next();
  }));

  const mods = {};
  ['attendance', 'fees', 'discounts', 'complaints', 'notices', 'doubts', 'chat', 'extras'].forEach((n) => { mods[n] = require(`./routes/${n}`); });

  app.use('/', require('./routes/auth'));
  app.use('/uploads', require('./routes/files'));
  app.use('/api', require('./routes/api')(mods));
  Object.values(mods).forEach((m) => { if (m.student) app.use('/', m.student); });
  Object.values(mods).forEach((m) => { if (m.admin) app.use('/admin', m.admin); });
  app.use('/admin', require('./routes/admin'));
  app.use('/', require('./routes/student'));

  app.use(notFound);
  app.use(errorHandler);

  const server = http.createServer(app);
  const io = new Server(server);
  io.engine.use(sessionMiddleware); // share the login session with sockets
  app.set('io', io);
  require('./sockets/chat')(io);

  const port = Number(process.env.PORT) || 3000;
  server.listen(port, () => {
    console.log(`Smart Library Platform running on http://localhost:${port}`);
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
