'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const notifications = require('./notificationService');
const audit = require('./auditService');

/** The user's current booking ban (or undefined). */
async function getActiveBan(userId) {
  const rows = await db.query(
    "SELECT * FROM penalties WHERE user_id = ? AND type = 'ban' AND is_active = 1 AND expires_at > ? ORDER BY expires_at DESC LIMIT 1",
    [userId, D.nowStr()],
  );
  return rows[0];
}

async function countStrikes(userId) {
  const [row] = await db.query("SELECT COUNT(*) AS n FROM penalties WHERE user_id = ? AND type = 'strike' AND is_active = 1", [userId]);
  return row.n;
}

/**
 * Record a no-show strike. When the strike count reaches the configured limit the user is
 * banned from booking for `ban_days` and the strikes are reset.
 */
async function addStrike(userId, bookingId, reason) {
  const S = await settingsService.getSettings();
  const now = D.nowStr();
  await db.query(
    "INSERT INTO penalties (user_id, type, reason, booking_id, is_active, created_at) VALUES (?, 'strike', ?, ?, 1, ?)",
    [userId, reason, bookingId, now],
  );
  const strikes = await countStrikes(userId);

  if (strikes >= S.strikes_before_ban) {
    const expires = D.fmtDateTime(D.addMinutes(new Date(), S.ban_days * 24 * 60));
    await db.query(
      "INSERT INTO penalties (user_id, type, reason, booking_id, is_active, expires_at, created_at) VALUES (?, 'ban', ?, ?, 1, ?, ?)",
      [userId, `Reached ${strikes} no-show strikes`, bookingId, expires, now],
    );
    await db.query("UPDATE penalties SET is_active = 0 WHERE user_id = ? AND type = 'strike'", [userId]);
    await notifications.create(
      userId, 'danger', 'Booking suspended',
      `You missed ${strikes} bookings. You cannot book seats until ${D.dispDateTime(expires)}.`, '/dashboard',
    );
    await audit.log({ userId: null, action: 'ban_created', entity: 'user', entityId: userId, details: `Ban until ${expires}` });
    return { banned: true, expires, strikes };
  }

  await notifications.create(
    userId, 'warning', `No-show strike ${strikes} of ${S.strikes_before_ban}`,
    'You did not check in on time and your seat was released. Repeated no-shows lead to a temporary booking ban.', '/dashboard',
  );
  return { banned: false, strikes };
}

/** Active strikes and live bans, for the admin penalties page. */
async function listActive() {
  return db.query(
    `SELECT p.*, u.name AS user_name, u.email AS user_email
       FROM penalties p JOIN users u ON u.id = p.user_id
      WHERE p.is_active = 1 AND (p.type = 'strike' OR p.expires_at > ?)
      ORDER BY p.type DESC, p.created_at DESC`,
    [D.nowStr()],
  );
}

async function removePenalty(id, actorId, ip) {
  const res = await db.query('UPDATE penalties SET is_active = 0 WHERE id = ? AND is_active = 1', [id]);
  if (!res.affectedRows) throw new AppError('That penalty was not found or is already removed.', 404);
  await audit.log({ userId: actorId, action: 'penalty_removed', entity: 'penalty', entityId: id, ip });
}

async function resetUser(userId, actorId, ip) {
  await db.query('UPDATE penalties SET is_active = 0 WHERE user_id = ? AND is_active = 1', [userId]);
  await notifications.create(userId, 'success', 'Penalties cleared', 'Your strikes and booking ban were cleared by the library team.', '/dashboard');
  await audit.log({ userId: actorId, action: 'penalties_reset', entity: 'user', entityId: userId, ip });
}

module.exports = { getActiveBan, countStrikes, addStrike, listActive, removePenalty, resetUser };
