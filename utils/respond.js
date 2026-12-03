'use strict';
// Consistent JSON envelope: { success, message, data }
const ok = (res, message = 'OK', data = null) => res.json({ success: true, message, data });
const fail = (res, message = 'Something went wrong.', status = 400, data = null) =>
  res.status(status).json({ success: false, message, data });

module.exports = { ok, fail };
