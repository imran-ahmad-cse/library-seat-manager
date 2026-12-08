'use strict';
// Socket.IO: real-time chat. The login session is shared with the socket (see server.js), so every
// event is checked against the same user, role, ban and rate-limit rules as the HTTP fallback.
const db = require('../config/db');
const chat = require('../services/chatService');

async function presence(io, roomId) {
  const sockets = await io.in(`view:${roomId}`).fetchSockets();
  const users = new Set(sockets.map((s) => s.data.user.id));
  io.to(`view:${roomId}`).emit('presence', { room_id: roomId, count: users.size });
}

module.exports = (io) => {
  io.use(async (socket, next) => {
    try {
      const sess = socket.request.session;
      if (!sess || !sess.user) return next(new Error('unauthorized'));
      const [u] = await db.query('SELECT id, name, role, status, chat_rules_at FROM users WHERE id = ?', [sess.user.id]);
      if (!u || u.status !== 'active') return next(new Error('unauthorized'));
      if (await chat.activeBan(u.id)) return next(new Error('muted'));
      socket.data.user = u;
      return next();
    } catch (e) { return next(new Error('error')); }
  });

  io.on('connection', async (socket) => {
    const u = socket.data.user;
    socket.join(`user:${u.id}`);
    try { (await chat.roomsFor(u)).forEach((r) => socket.join(`room:${r.id}`)); } catch (_) { /* rooms load later */ }

    const reply = (ack, payload) => { if (typeof ack === 'function') ack(payload); };
    const fail = (ack, e) => reply(ack, { success: false, message: e.expose ? e.message : 'Something went wrong.' });

    socket.on('join_room', async (roomId, ack) => {
      try {
        const id = parseInt(roomId, 10);
        await chat.assertAccess(u, id);
        socket.join(`room:${id}`); socket.join(`view:${id}`);
        await presence(io, id);
        reply(ack, { success: true });
      } catch (e) { fail(ack, e); }
    });

    socket.on('leave_room', async (roomId) => {
      const id = parseInt(roomId, 10);
      socket.leave(`view:${id}`);
      await presence(io, id);
    });

    socket.on('message', async (data, ack) => {
      try {
        const id = parseInt(data && data.room_id, 10);
        const msg = await chat.send(u, id, data.body, null, data.reply_to);
        io.to(`room:${id}`).emit('message', msg);
        reply(ack, { success: true, id: msg.id });
      } catch (e) { fail(ack, e); }
    });

    socket.on('typing', (data) => {
      const id = parseInt(data && data.room_id, 10);
      if (id && socket.rooms.has(`view:${id}`)) socket.to(`view:${id}`).emit('typing', { room_id: id, name: u.name });
    });

    socket.on('delete_message', async (data, ack) => {
      try {
        const r = await chat.deleteMessage(u, parseInt(data && data.id, 10));
        io.to(`room:${r.room_id}`).emit('message_deleted', r);
        reply(ack, { success: true });
      } catch (e) { fail(ack, e); }
    });

    socket.on('mod_ban', async (data, ack) => {
      try {
        const r = await chat.ban(u, data && data.user_id, data && data.hours, data && data.reason);
        io.in(`user:${r.userId}`).emit('muted', { until: r.until });
        io.in(`user:${r.userId}`).disconnectSockets(true);
        reply(ack, { success: true, until: r.until });
      } catch (e) { fail(ack, e); }
    });

    socket.on('disconnecting', () => {
      [...socket.rooms].filter((r) => r.startsWith('view:')).forEach((r) => {
        const id = parseInt(r.slice(5), 10);
        setTimeout(() => presence(io, id).catch(() => {}), 200);
      });
    });
  });
};
