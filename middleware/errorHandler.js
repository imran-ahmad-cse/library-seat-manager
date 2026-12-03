'use strict';

/** Wrap async route handlers so rejected promises reach the error handler. */
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function notFound(req, res, next) {
  const err = new Error('The page you are looking for does not exist.');
  err.status = 404;
  err.expose = true;
  next(err);
}

const TITLES = { 403: 'Access denied', 404: 'Page not found', 429: 'Too many requests' };

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  const message = err.expose || status < 500 ? err.message : 'Something went wrong on our side. Please try again in a moment.';

  const wantsJson = req.originalUrl.startsWith('/api/') || req.xhr || req.accepts(['html', 'json']) === 'json';
  if (wantsJson) return res.status(status).json({ success: false, message, data: null });

  return res.status(status).render('error', {
    title: TITLES[status] || (status >= 500 ? 'Something went wrong' : 'Error'),
    code: status,
    message,
  });
}

module.exports = { wrap, notFound, errorHandler };
