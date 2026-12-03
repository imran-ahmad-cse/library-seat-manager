'use strict';
const { AppError } = require('../utils/validators');

/** Allow only the listed roles, e.g. requireRole('admin', 'staff'). Must run after requireLogin. */
function requireRole(...roles) {
  return (req, res, next) => {
    const user = req.session && req.session.user;
    if (user && roles.includes(user.role)) return next();
    return next(new AppError('You do not have permission to open this page.', 403));
  };
}

module.exports = { requireRole };
