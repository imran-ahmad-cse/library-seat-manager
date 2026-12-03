'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');

/** type: info | success | warning | danger */
async function create(userId, type, title, message, link = null, conn = null) {
  await db.run(
    conn,
    'INSERT INTO notifications (user_id, type, title, message, link, created_at) VALUES (?,?,?,?,?,?)',
    [userId, type, String(title).slice(0, 120), String(message).slice(0, 500), link, D.nowStr()],
  );
}

/** Alert every active admin and staff member (overstays, pending sign-ups...). */
async function notifyStaff(type, title, message, link = null) {
  const staff = await db.query("SELECT id FROM users WHERE role IN ('admin','staff') AND status = 'active'");
  for (const s of staff) {
    await create(s.id, type, title, message, link);
  }
}

async function list(userId, limit = 50) {
  return db.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?', [userId, Number(limit) || 50]);
}

async function unreadCount(userId) {
  const [row] = await db.query('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND is_read = 0', [userId]);
  return row.n;
}

/** Mark one notification (id) or all notifications as read. */
async function markRead(userId, id = null) {
  if (id) {
    await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND id = ?', [userId, id]);
  } else {
    await db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [userId]);
  }
}

module.exports = { create, notifyStaff, list, unreadCount, markRead };
