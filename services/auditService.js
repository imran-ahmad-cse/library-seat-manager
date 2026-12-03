'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');

/** Writes an audit-log row. Never throws: a logging problem must not break the user's action. */
async function log({ userId = null, action, entity, entityId = null, details = null, ip = null }) {
  try {
    await db.query(
      'INSERT INTO audit_logs (user_id, action, entity, entity_id, details, ip, created_at) VALUES (?,?,?,?,?,?,?)',
      [userId, action, entity, entityId, details ? String(details).slice(0, 500) : null, ip, D.nowStr()],
    );
  } catch (err) {
    console.error('[audit] failed to write log:', err.message);
  }
}

module.exports = { log };
