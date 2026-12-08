'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const audit = require('./auditService');

const MODERATORS = ['admin', 'mentor'];
const isMod = (u) => MODERATORS.includes(u.role);
const rateWindow = new Map(); // userId -> recent message timestamps (in memory, per process)

function rateCheck(userId, limit) {
  const now = Date.now();
  const arr = (rateWindow.get(userId) || []).filter((t) => now - t < 60000);
  if (arr.length >= limit) { rateWindow.set(userId, arr); throw new AppError('You are sending messages too fast. Please slow down for a moment.', 429); }
  arr.push(now); rateWindow.set(userId, arr);
}

async function activeBan(userId) {
  const [b] = await db.query('SELECT * FROM chat_bans WHERE user_id = ? AND until_at > ? ORDER BY until_at DESC LIMIT 1', [userId, D.nowStr()]);
  return b || null;
}

async function getRoom(roomId) {
  const [r] = await db.query('SELECT * FROM chat_rooms WHERE id = ?', [roomId]);
  if (!r) throw new AppError('Chat room not found.', 404);
  return r;
}

/** Rooms are open to every logged-in user; direct messages only to their two members. */
async function assertAccess(user, roomId) {
  const room = await getRoom(roomId);
  if (room.kind === 'dm') {
    const [m] = await db.query('SELECT 1 AS ok FROM chat_members WHERE room_id = ? AND user_id = ?', [roomId, user.id]);
    if (!m) throw new AppError('Chat not found.', 404);
  }
  return room;
}

async function roomsFor(user) {
  const rows = await db.query(
    `SELECT r.id, r.kind, r.name, r.description,
            (SELECT COUNT(*) FROM chat_messages m WHERE m.room_id = r.id AND m.deleted = 0 AND m.user_id <> ? AND m.id > COALESCE(cm.last_read_id, 0)) AS unread,
            (SELECT u.name FROM chat_members x JOIN users u ON u.id = x.user_id WHERE x.room_id = r.id AND x.user_id <> ? LIMIT 1) AS other_name,
            (SELECT x.user_id FROM chat_members x WHERE x.room_id = r.id AND x.user_id <> ? LIMIT 1) AS other_id
       FROM chat_rooms r LEFT JOIN chat_members cm ON cm.room_id = r.id AND cm.user_id = ?
      WHERE r.kind = 'room' OR (r.kind = 'dm' AND EXISTS (SELECT 1 FROM chat_members z WHERE z.room_id = r.id AND z.user_id = ?))
      ORDER BY r.kind, r.name`, [user.id, user.id, user.id, user.id, user.id]);
  return rows.map((r) => ({ ...r, title: r.kind === 'dm' ? (r.other_name || 'Direct message') : r.name }));
}

const FORMAT = `SELECT m.id, m.room_id, m.user_id, m.body, m.image, m.reply_to, m.deleted, m.created_at, u.name, u.role,
                       r.body AS reply_body, ru.name AS reply_name
                  FROM chat_messages m JOIN users u ON u.id = m.user_id
                  LEFT JOIN chat_messages r ON r.id = m.reply_to LEFT JOIN users ru ON ru.id = r.user_id`;
const shape = (m) => ({ ...m, body: m.deleted ? '' : m.body, image: m.deleted ? null : m.image, reply_body: m.reply_body ? String(m.reply_body).slice(0, 80) : null });

async function history(user, roomId, { before = 0, after = 0, limit = 30 } = {}) {
  await assertAccess(user, roomId);
  let rows;
  if (after) rows = await db.query(`${FORMAT} WHERE m.room_id = ? AND m.id > ? ORDER BY m.id ASC LIMIT 100`, [roomId, after]);
  else if (before) rows = (await db.query(`${FORMAT} WHERE m.room_id = ? AND m.id < ? ORDER BY m.id DESC LIMIT ?`, [roomId, before, limit])).reverse();
  else rows = (await db.query(`${FORMAT} WHERE m.room_id = ? ORDER BY m.id DESC LIMIT ?`, [roomId, limit])).reverse();
  return rows.map(shape);
}

async function markRead(user, roomId, lastId) {
  await db.query(
    'INSERT INTO chat_members (room_id, user_id, last_read_id) VALUES (?,?,?) ON DUPLICATE KEY UPDATE last_read_id = GREATEST(last_read_id, ?)',
    [roomId, user.id, lastId || 0, lastId || 0]);
}

async function send(user, roomId, body, image = null, replyTo = null) {
  const S = await settingsService.getSettings();
  const [u] = await db.query('SELECT id, name, role, status, chat_rules_at FROM users WHERE id = ?', [user.id]);
  if (!u || u.status !== 'active') throw new AppError('Your account cannot chat right now.', 403);
  if (u.role === 'student' && !u.chat_rules_at) throw new AppError('Please accept the chat rules first.', 403);
  const ban = await activeBan(u.id);
  if (ban) throw new AppError(`You are muted in chat until ${D.dispDateTime(ban.until_at)}.`, 403);
  const room = await assertAccess(u, roomId);
  const text = String(body || '').trim();
  if (!text && !image) throw new AppError('Type a message first.');
  if (text.length > 1000) throw new AppError('Messages can be at most 1000 characters.');
  const words = String(S.chat_blocked_words || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  const lower = text.toLowerCase();
  if (words.some((w) => lower.includes(w))) throw new AppError('Your message contains a word that is not allowed here.', 422);
  rateCheck(u.id, S.chat_rate_per_min);
  if (room.kind === 'dm') {
    const [other] = await db.query('SELECT user_id FROM chat_members WHERE room_id = ? AND user_id <> ?', [roomId, u.id]);
    if (other) {
      const [blk] = await db.query('SELECT 1 AS b FROM chat_blocks WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)', [other.user_id, u.id, u.id, other.user_id]);
      if (blk) throw new AppError('You cannot message this person.', 403);
    }
  }
  let reply = null;
  if (replyTo) { const [r] = await db.query('SELECT id FROM chat_messages WHERE id = ? AND room_id = ?', [parseInt(replyTo, 10) || 0, roomId]); reply = r ? r.id : null; }
  const res = await db.query('INSERT INTO chat_messages (room_id, user_id, body, image, reply_to, created_at) VALUES (?,?,?,?,?,?)', [roomId, u.id, text, image, reply, D.nowStr()]);
  await markRead(u, roomId, res.insertId);
  const [m] = await db.query(`${FORMAT} WHERE m.id = ?`, [res.insertId]);
  return shape(m);
}

async function deleteMessage(user, id, ip) {
  const [m] = await db.query('SELECT id, room_id, user_id, deleted FROM chat_messages WHERE id = ?', [id]);
  if (!m) throw new AppError('Message not found.', 404);
  if (m.user_id !== user.id && !isMod(user)) throw new AppError('You cannot delete this message.', 403);
  await db.query('UPDATE chat_messages SET deleted = 1 WHERE id = ?', [id]);
  await audit.log({ userId: user.id, action: 'chat_message_deleted', entity: 'chat_message', entityId: id, ip });
  return { id, room_id: m.room_id };
}

async function report(user, messageId, reason) {
  const why = String(reason || '').trim();
  if (why.length < 3) throw new AppError('Please say why you are reporting this message.');
  const [m] = await db.query('SELECT id, user_id FROM chat_messages WHERE id = ? AND deleted = 0', [messageId]);
  if (!m) throw new AppError('Message not found.', 404);
  if (m.user_id === user.id) throw new AppError('You cannot report your own message.');
  const [dupe] = await db.query("SELECT id FROM chat_reports WHERE message_id = ? AND reporter_id = ? AND status = 'open'", [messageId, user.id]);
  if (dupe) throw new AppError('You already reported this message.', 409);
  await db.query('INSERT INTO chat_reports (message_id, reporter_id, reason, created_at) VALUES (?,?,?,?)', [messageId, user.id, why.slice(0, 255), D.nowStr()]);
  await audit.log({ userId: user.id, action: 'chat_report', entity: 'chat_message', entityId: messageId, details: why });
}

async function ban(actor, userId, hours, reason, ip) {
  if (!isMod(actor)) throw new AppError('Only mentors and admins can mute people.', 403);
  const h = Math.min(Math.max(parseInt(hours, 10) || 24, 1), 24 * 90);
  const [t] = await db.query('SELECT id, role FROM users WHERE id = ?', [parseInt(userId, 10) || 0]);
  if (!t) throw new AppError('User not found.', 404);
  if (t.id === actor.id || t.role === 'admin') throw new AppError('You cannot mute this person.', 403);
  const until = D.fmtDateTime(D.addMinutes(new Date(), h * 60));
  await db.query('INSERT INTO chat_bans (user_id, until_at, reason, created_by, created_at) VALUES (?,?,?,?,?)', [t.id, until, String(reason || 'Breaking the chat rules').slice(0, 255), actor.id, D.nowStr()]);
  await audit.log({ userId: actor.id, action: 'chat_ban', entity: 'user', entityId: t.id, details: `${h}h: ${reason || ''}`, ip });
  return { userId: t.id, until };
}

async function liftBan(actor, id, ip) {
  if (!isMod(actor)) throw new AppError('Only mentors and admins can do this.', 403);
  await db.query('UPDATE chat_bans SET until_at = ? WHERE id = ?', [D.nowStr(), id]);
  await audit.log({ userId: actor.id, action: 'chat_ban_lifted', entity: 'chat_ban', entityId: id, ip });
}

async function moderationQueue() {
  const reports = await db.query(
    `SELECT cr.*, m.body, m.image, m.deleted, m.user_id AS author_id, au.name AS author, ru.name AS reporter, r.name AS room
       FROM chat_reports cr JOIN chat_messages m ON m.id = cr.message_id JOIN users au ON au.id = m.user_id JOIN users ru ON ru.id = cr.reporter_id JOIN chat_rooms r ON r.id = m.room_id
      WHERE cr.status = 'open' ORDER BY cr.id`);
  const bans = await db.query('SELECT b.*, u.name FROM chat_bans b JOIN users u ON u.id = b.user_id WHERE b.until_at > ? ORDER BY b.until_at', [D.nowStr()]);
  const rooms = await db.query("SELECT * FROM chat_rooms WHERE kind = 'room' ORDER BY name");
  return { reports, bans, rooms };
}

async function resolveReport(actor, id, action, hours, ip) {
  if (!isMod(actor)) throw new AppError('Only mentors and admins can do this.', 403);
  const [r] = await db.query('SELECT cr.*, m.user_id AS author_id FROM chat_reports cr JOIN chat_messages m ON m.id = cr.message_id WHERE cr.id = ?', [id]);
  if (!r) throw new AppError('Report not found.', 404);
  let deleted = null; let banned = null;
  if (action === 'delete' || action === 'ban') deleted = await deleteMessage(actor, r.message_id, ip);
  if (action === 'ban') banned = await ban(actor, r.author_id, hours, `Reported: ${r.reason}`, ip);
  await db.query("UPDATE chat_reports SET status = 'resolved', handled_by = ? WHERE id = ?", [actor.id, id]);
  await audit.log({ userId: actor.id, action: `chat_report_${action}`, entity: 'chat_report', entityId: id, ip });
  return { deleted, banned };
}

async function getOrCreateDm(user, otherId) {
  const S = await settingsService.getSettings();
  const [o] = await db.query("SELECT id, role, status FROM users WHERE id = ?", [parseInt(otherId, 10) || 0]);
  if (!o || o.status !== 'active' || o.id === user.id) throw new AppError('You cannot message this person.');
  if (user.role === 'student' && o.role === 'student' && !S.chat_student_dm) throw new AppError('Direct messages between students are turned off.', 403);
  const [blk] = await db.query('SELECT 1 AS b FROM chat_blocks WHERE (user_id = ? AND blocked_id = ?) OR (user_id = ? AND blocked_id = ?)', [o.id, user.id, user.id, o.id]);
  if (blk) throw new AppError('You cannot message this person.', 403);
  const key = `${Math.min(user.id, o.id)}-${Math.max(user.id, o.id)}`;
  let [room] = await db.query('SELECT id FROM chat_rooms WHERE dm_key = ?', [key]);
  if (!room) {
    try {
      const r = await db.query("INSERT INTO chat_rooms (kind, name, dm_key, created_at) VALUES ('dm', 'Direct message', ?, ?)", [key, D.nowStr()]);
      room = { id: r.insertId };
      await db.query('INSERT INTO chat_members (room_id, user_id) VALUES (?,?), (?,?)', [room.id, user.id, room.id, o.id]);
    } catch (e) {
      if (e.code !== 'ER_DUP_ENTRY') throw e;
      [room] = await db.query('SELECT id FROM chat_rooms WHERE dm_key = ?', [key]);
    }
  }
  return room.id;
}

async function searchUsers(user, q) {
  const S = await settingsService.getSettings();
  const like = `%${String(q || '').trim()}%`;
  if (String(q || '').trim().length < 2) return [];
  const roles = user.role === 'student' && !S.chat_student_dm ? "('mentor','staff','admin')" : "('student','mentor','staff','admin')";
  return db.query(`SELECT id, name, role, member_no FROM users WHERE status = 'active' AND id <> ? AND role IN ${roles} AND (name LIKE ? OR member_no LIKE ?) ORDER BY name LIMIT 10`, [user.id, like, like]);
}

async function block(user, targetId, on) {
  const id = parseInt(targetId, 10) || 0;
  if (!id || id === user.id) throw new AppError('Choose someone to block.');
  if (on) await db.query('INSERT IGNORE INTO chat_blocks (user_id, blocked_id) VALUES (?,?)', [user.id, id]);
  else await db.query('DELETE FROM chat_blocks WHERE user_id = ? AND blocked_id = ?', [user.id, id]);
}

async function createRoom(actor, name, description, ip) {
  const n = String(name || '').trim();
  if (n.length < 2 || n.length > 80) throw new AppError('Room name must be 2-80 characters.');
  try {
    const r = await db.query("INSERT INTO chat_rooms (kind, name, description, created_at) VALUES ('room', ?, ?, ?)", [n, String(description || '').slice(0, 200) || null, D.nowStr()]);
    await audit.log({ userId: actor.id, action: 'chat_room_created', entity: 'chat_room', entityId: r.insertId, details: n, ip });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new AppError('A room with that name already exists.', 409); throw e; }
}

async function deleteRoom(actor, id, ip) {
  const r = await db.query("DELETE FROM chat_rooms WHERE id = ? AND kind = 'room'", [id]);
  if (!r.affectedRows) throw new AppError('Room not found.', 404);
  await audit.log({ userId: actor.id, action: 'chat_room_deleted', entity: 'chat_room', entityId: id, ip });
}

async function purgeOld() {
  const S = await settingsService.getSettings();
  const cutoff = D.fmtDateTime(D.addMinutes(new Date(), -S.chat_retention_days * 24 * 60));
  const r = await db.query('DELETE FROM chat_messages WHERE created_at < ?', [cutoff]);
  return r.affectedRows || 0;
}

module.exports = { isMod, activeBan, assertAccess, roomsFor, history, markRead, send, deleteMessage, report, ban, liftBan, moderationQueue, resolveReport, getOrCreateDm, searchUsers, block, createRoom, deleteRoom, purgeOld };
