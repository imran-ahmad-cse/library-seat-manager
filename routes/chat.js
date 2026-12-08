'use strict';
const express = require('express');
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { upload } = require('../middleware/upload');
const { AppError } = require('../utils/validators');
const { ok } = require('../utils/respond');
const D = require('../utils/dateHelpers');
const chat = require('../services/chatService');

const student = express.Router();
const api = express.Router();
const mod = requireRole('admin', 'mentor');
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const go = (to, fn) => wrap(async (req, res) => {
  try { const m = await fn(req, res); if (m) req.flash('success', m); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect(typeof to === 'function' ? to(req) : to);
});

student.get('/chat', requireLogin, wrap(async (req, res) => {
  const me = req.session.user;
  const [rooms, [u]] = await Promise.all([chat.roomsFor(me), db.query('SELECT chat_rules_at FROM users WHERE id = ?', [me.id])]);
  const ban = await chat.activeBan(me.id);
  const wanted = parseInt(req.query.room, 10) || 0;
  const active = rooms.find((r) => r.id === wanted) || null;
  const config = { me: { id: me.id, name: me.name, role: me.role }, rooms, active: active ? active.id : null, rulesAccepted: !!u.chat_rules_at || me.role !== 'student', muted: ban ? ban.until_at : null, canModerate: chat.isMod(me) };
  res.render('chat/index', { title: 'Chat', config, rooms, ban });
}));

student.post('/chat/accept-rules', requireLogin, wrap(async (req, res) => {
  await db.query('UPDATE users SET chat_rules_at = ? WHERE id = ?', [D.nowStr(), req.session.user.id]);
  res.redirect('/chat');
}));

student.get('/chat/moderation', requireLogin, mod, wrap(async (req, res) => {
  res.render('chat/moderation', { title: 'Chat moderation', ...(await chat.moderationQueue()) });
}));
student.post('/chat/moderation/reports/:id', requireLogin, mod, go('/chat/moderation', async (req) => {
  const act = ['dismiss', 'delete', 'ban'].includes(req.body.action) ? req.body.action : 'dismiss';
  const r = await chat.resolveReport(req.session.user, num(req.params.id), act, req.body.hours, req.ip);
  const io = req.app.get('io');
  if (r.deleted && io) io.to(`room:${r.deleted.room_id}`).emit('message_deleted', r.deleted);
  if (r.banned && io) { io.in(`user:${r.banned.userId}`).emit('muted', { until: r.banned.until }); io.in(`user:${r.banned.userId}`).disconnectSockets(true); }
  return act === 'dismiss' ? 'Report dismissed.' : (act === 'ban' ? 'Message deleted and the person was muted.' : 'Message deleted.');
}));
student.post('/chat/moderation/bans/:id/lift', requireLogin, mod, go('/chat/moderation', async (req) => { await chat.liftBan(req.session.user, num(req.params.id), req.ip); return 'Mute lifted.'; }));
student.post('/chat/rooms', requireLogin, requireRole('admin'), go('/chat/moderation', async (req) => { await chat.createRoom(req.session.user, req.body.name, req.body.description, req.ip); return 'Room created.'; }));
student.post('/chat/rooms/:id/delete', requireLogin, requireRole('admin'), go('/chat/moderation', async (req) => { await chat.deleteRoom(req.session.user, num(req.params.id), req.ip); return 'Room deleted.'; }));

/* ---------------- JSON API (also the fallback when sockets are blocked) ---------------- */
api.get('/rooms', wrap(async (req, res) => ok(res, 'OK', await chat.roomsFor(req.session.user))));

api.get('/rooms/:id/messages', wrap(async (req, res) => {
  const id = num(req.params.id);
  const msgs = await chat.history(req.session.user, id, { before: parseInt(req.query.before, 10) || 0, after: parseInt(req.query.after, 10) || 0 });
  if (!req.query.before && msgs.length) await chat.markRead(req.session.user, id, msgs[msgs.length - 1].id);
  ok(res, 'OK', msgs);
}));

api.post('/rooms/:id/messages', ...upload('image', 'chat'), wrap(async (req, res) => {
  const id = num(req.params.id);
  const msg = await chat.send(req.session.user, id, req.body.body, req.savedFile, req.body.reply_to);
  const io = req.app.get('io');
  if (io) io.to(`room:${id}`).emit('message', msg);
  ok(res, 'Sent.', msg);
}));

api.post('/rooms/:id/read', wrap(async (req, res) => { await chat.assertAccess(req.session.user, num(req.params.id)); await chat.markRead(req.session.user, num(req.params.id), parseInt(req.body.last_id, 10) || 0); ok(res, 'OK'); }));

api.post('/messages/:id/report', wrap(async (req, res) => { await chat.report(req.session.user, num(req.params.id), req.body.reason); ok(res, 'Thanks. A moderator will look at it.'); }));
api.post('/messages/:id/delete', wrap(async (req, res) => {
  const r = await chat.deleteMessage(req.session.user, num(req.params.id), req.ip);
  const io = req.app.get('io'); if (io) io.to(`room:${r.room_id}`).emit('message_deleted', r);
  ok(res, 'Message deleted.', r);
}));

api.get('/users', wrap(async (req, res) => ok(res, 'OK', await chat.searchUsers(req.session.user, req.query.q))));
api.post('/dm', wrap(async (req, res) => ok(res, 'OK', { room_id: await chat.getOrCreateDm(req.session.user, req.body.user_id) })));
api.post('/block', wrap(async (req, res) => { await chat.block(req.session.user, req.body.user_id, req.body.on !== false); ok(res, req.body.on === false ? 'Unblocked.' : 'Blocked. They can no longer message you.'); }));

module.exports = { student, api };
