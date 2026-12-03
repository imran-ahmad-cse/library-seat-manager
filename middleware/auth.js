'use strict';

function requireLogin(req, res, next) {
  if (req.session && req.session.user) return next();
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(401).json({ success: false, message: 'Please log in first.', data: null });
  }
  req.session.returnTo = req.originalUrl;
  return res.redirect('/login');
}

function requireGuest(req, res, next) {
  if (req.session && req.session.user) return res.redirect('/');
  return next();
}

module.exports = { requireLogin, requireGuest };
