'use strict';
// Lightweight synchroniser-token CSRF protection (csurf is deprecated).
// Forms send `_csrf`; fetch() calls send the `X-CSRF-Token` header (read from the <meta> tag).
const crypto = require('crypto');

module.exports = function csrf(req, res, next) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  res.locals.csrfToken = req.session.csrfToken;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token') || '';
  const a = Buffer.from(String(sent));
  const b = Buffer.from(req.session.csrfToken);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return next();

  const err = new Error('Your session security token is missing or expired. Please refresh the page and try again.');
  err.status = 403;
  err.expose = true;
  return next(err);
};
