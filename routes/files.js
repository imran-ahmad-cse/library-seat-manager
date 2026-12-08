'use strict';
// GET /uploads/:folder/:file - authenticated file serving with ownership checks.
const path = require('path');
const fs = require('fs');
const router = require('express').Router();
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { wrap } = require('../middleware/errorHandler');
const { AppError } = require('../utils/validators');
const { ROOT } = require('../middleware/upload');

const STAFF = ['admin', 'staff'];
// folder -> [table, column, owner column] for private files; other folders just need a login
const PRIVATE = {
  payments: ['fee_payments', 'screenshot', 'user_id'],
  complaints: ['complaints', 'photo', 'user_id'],
  leave: ['leave_requests', 'attachment', 'user_id'],
};

router.get('/:folder/:file', requireLogin, wrap(async (req, res) => {
  const { folder, file } = req.params;
  if (!/^[a-z]+$/.test(folder) || !/^[a-f0-9]{32}\.(jpg|png|webp|pdf)$/.test(file)) throw new AppError('File not found.', 404);
  const rule = PRIVATE[folder];
  if (rule) {
    const [row] = await db.query(`SELECT \`${rule[2]}\` AS owner FROM \`${rule[0]}\` WHERE \`${rule[1]}\` = ? LIMIT 1`, [`${folder}/${file}`]);
    const me = req.session.user;
    if (!row || (row.owner !== me.id && !STAFF.includes(me.role))) throw new AppError('File not found.', 404);
  }
  const full = path.join(ROOT, folder, file);
  if (!fs.existsSync(full)) throw new AppError('File not found.', 404);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(full);
}));

module.exports = router;
