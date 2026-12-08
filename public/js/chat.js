// Live chat client: Socket.IO with automatic fallback to polling when sockets are blocked.
(function () {
  'use strict';
  var cfgEl = document.getElementById('chat-config');
  if (!cfgEl || !document.getElementById('chatLog')) return;
  var cfg = JSON.parse(cfgEl.textContent);
  var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';
  var $ = function (id) { return document.getElementById(id); };
  var rooms = cfg.rooms.slice();
  var active = null; var lastId = {}; var firstId = {}; var socket = null; var connected = false;
  var replyTo = null; var typingHide = null; var lastTyping = 0; var pollTimer = null;
  var muted = !!cfg.muted;

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  function roomById(id) { return rooms.find(function (r) { return r.id === id; }); }
  function atBottom(log) { return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }

  /* ---------- room list ---------- */
  function renderRooms() {
    var list = $('roomList'); var dm = $('dmList');
    list.innerHTML = ''; dm.innerHTML = '';
    rooms.forEach(function (r) {
      var b = el('button', 'list-group-item list-group-item-action d-flex justify-content-between align-items-center' + (active === r.id ? ' active' : ''));
      b.type = 'button'; b.dataset.room = r.id;
      b.append(el('span', 'text-truncate', (r.kind === 'dm' ? '' : '# ') + r.title));
      if (r.unread > 0 && active !== r.id) b.append(el('span', 'badge rounded-pill text-bg-danger', String(r.unread)));
      (r.kind === 'dm' ? dm : list).append(b);
    });
    if (!dm.children.length) dm.append(el('div', 'small text-body-secondary px-2 py-1', 'No direct chats yet.'));
  }

  async function refreshRooms() {
    var r = await api('GET', '/api/chat/rooms');
    if (r.success) { rooms = r.data.map(function (x) { if (x.id === active) x.unread = 0; return x; }); renderRooms(); }
  }

  /* ---------- messages ---------- */
  function actionBtn(label, act, cls) { var b = el('button', 'btn btn-link btn-sm p-0 me-2 ' + (cls || ''), label); b.type = 'button'; b.dataset.act = act; return b; }

  function messageNode(m) {
    var mine = m.user_id === cfg.me.id;
    var d = el('div', 'msg' + (mine ? ' me' : '')); d.dataset.id = m.id; d.dataset.user = m.user_id;
    d.append(el('div', 'meta', m.name + (m.role !== 'student' ? ' (' + m.role + ')' : '') + ' · ' + String(m.created_at).slice(11, 16)));
    if (m.deleted) { d.append(el('em', 'text-body-secondary', 'Message deleted')); return d; }
    if (m.reply_to && m.reply_body) d.append(el('div', 'reply-ref', (m.reply_name || '') + ': ' + m.reply_body));
    if (m.body) d.append(el('div', 'pre-wrap', m.body));
    if (m.image) {
      var a = el('a'); a.href = '/uploads/' + m.image; a.target = '_blank'; a.rel = 'noopener';
      var im = el('img'); im.src = '/uploads/' + m.image; im.alt = 'Picture shared in chat'; im.loading = 'lazy';
      a.append(im); d.append(a);
    }
    var acts = el('div', 'small mt-1');
    acts.append(actionBtn('Reply', 'reply'));
    if (!mine) acts.append(actionBtn('Report', 'report', 'text-danger'));
    if (mine || cfg.canModerate) acts.append(actionBtn('Delete', 'delete', 'text-danger'));
    if (cfg.canModerate && !mine) acts.append(actionBtn('Mute 24h', 'mute', 'text-danger'));
    d.append(acts);
    return d;
  }

  function append(msgs, forceScroll) {
    var log = $('chatLog');
    var stick = forceScroll || atBottom(log);
    msgs.forEach(function (m) {
      if (log.querySelector('[data-id="' + m.id + '"]')) return;
      log.append(messageNode(m));
      lastId[m.room_id] = Math.max(lastId[m.room_id] || 0, m.id);
      if (!firstId[m.room_id]) firstId[m.room_id] = m.id;
    });
    if (stick) log.scrollTop = log.scrollHeight;
  }

  async function openRoom(id) {
    var room = roomById(id); if (!room) return;
    active = id; room.unread = 0; replyTo = null; $('replyBar').classList.add('d-none');
    $('chatWrap').classList.add('in-room');
    $('roomTitle').textContent = (room.kind === 'dm' ? '' : '# ') + room.title;
    $('onlineCount').textContent = ''; $('typingNote').textContent = '';
    $('blockBtn').classList.toggle('d-none', room.kind !== 'dm');
    var log = $('chatLog'); log.innerHTML = '';
    log.append(el('div', 'text-center text-body-secondary py-4', 'Loading...'));
    renderRooms();
    try { history.replaceState(null, '', '/chat?room=' + id); } catch (e) { /* ignore */ }
    var r = await api('GET', '/api/chat/rooms/' + id + '/messages');
    log.innerHTML = '';
    if (!r.success) { log.append(el('div', 'text-center text-danger py-4', r.message)); return; }
    if (r.data.length >= 30) {
      var more = el('button', 'btn btn-sm btn-outline-secondary d-block mx-auto mb-2', 'Load older messages'); more.type = 'button'; more.dataset.act = 'older'; log.append(more);
    }
    if (!r.data.length) log.append(el('div', 'text-center text-body-secondary py-4', 'No messages yet. Say hello!'));
    append(r.data, true); log.scrollTop = log.scrollHeight;
    if (socket && connected) socket.emit('join_room', id, function (ack) { if (ack && !ack.success) toast(ack.message, 'warning'); });
    refreshRooms();
  }

  async function loadOlder() {
    var log = $('chatLog'); var before = firstId[active]; if (!before) return;
    var r = await api('GET', '/api/chat/rooms/' + active + '/messages?before=' + before);
    if (!r.success) { toast(r.message, 'danger'); return; }
    var btn = log.querySelector('[data-act="older"]');
    if (r.data.length < 30 && btn) btn.remove();
    var h = log.scrollHeight;
    var anchor = btn ? btn.nextSibling : log.firstChild;
    r.data.forEach(function (m) { if (!log.querySelector('[data-id="' + m.id + '"]')) log.insertBefore(messageNode(m), anchor); });
    if (r.data.length) firstId[active] = r.data[0].id;
    log.scrollTop = log.scrollHeight - h;
  }

  /* ---------- sending ---------- */
  function clearReply() { replyTo = null; $('replyBar').classList.add('d-none'); }

  async function send() {
    var input = $('chatInput'); var body = input.value.trim();
    if (!active) { toast('Choose a room first.', 'warning'); return; }
    if (!body || muted) return;
    var payload = { room_id: active, body: body, reply_to: replyTo ? replyTo.id : null };
    input.value = ''; clearReply();
    if (socket && connected) {
      socket.emit('message', payload, function (ack) { if (ack && !ack.success) { toast(ack.message, 'danger'); input.value = body; } });
    } else {
      var r = await api('POST', '/api/chat/rooms/' + active + '/messages', { body: body, reply_to: payload.reply_to });
      if (r.success) append([r.data], true); else { toast(r.message, 'danger'); input.value = body; }
    }
  }

  $('chatForm').addEventListener('submit', function (e) { e.preventDefault(); send(); });
  $('chatInput').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  $('chatInput').addEventListener('input', function () {
    if (socket && connected && active && Date.now() - lastTyping > 2000) { lastTyping = Date.now(); socket.emit('typing', { room_id: active }); }
  });

  $('chatImage').addEventListener('change', async function (e) {
    var f = e.target.files[0]; e.target.value = '';
    if (!f || !active) return;
    if (f.size > 2 * 1024 * 1024) { toast('Pictures can be at most 2 MB.', 'warning'); return; }
    var fd = new FormData(); fd.append('image', f); fd.append('body', $('chatInput').value.trim());
    if (replyTo) fd.append('reply_to', replyTo.id);
    try {
      var res = await fetch('/api/chat/rooms/' + active + '/messages', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: fd, credentials: 'same-origin' });
      var r = await res.json();
      if (r.success) { $('chatInput').value = ''; clearReply(); append([r.data], true); } else toast(r.message, 'danger');
    } catch (err) { toast('Could not send the picture.', 'danger'); }
  });

  /* ---------- message actions ---------- */
  $('chatLog').addEventListener('click', async function (e) {
    var btn = e.target.closest('[data-act]'); if (!btn) return;
    if (btn.dataset.act === 'older') { loadOlder(); return; }
    var node = btn.closest('.msg'); var id = parseInt(node.dataset.id, 10);
    if (btn.dataset.act === 'reply') {
      var text = (node.querySelector('.pre-wrap') || {}).textContent || '(picture)';
      replyTo = { id: id }; $('replyText').textContent = 'Replying to: ' + text.slice(0, 60); $('replyBar').classList.remove('d-none'); $('chatInput').focus();
    } else if (btn.dataset.act === 'report') {
      var why = window.prompt('Why are you reporting this message?');
      if (!why) return;
      var r = await api('POST', '/api/chat/messages/' + id + '/report', { reason: why });
      toast(r.message, r.success ? 'success' : 'danger');
    } else if (btn.dataset.act === 'delete') {
      if (!(await confirmDanger({ title: 'Delete message?', message: 'This message will be removed for everyone.', okText: 'Delete' }))) return;
      var d = await api('POST', '/api/chat/messages/' + id + '/delete');
      toast(d.message, d.success ? 'success' : 'danger');
    } else if (btn.dataset.act === 'mute') {
      if (!(await confirmDanger({ title: 'Mute this person?', message: 'They will not be able to chat for 24 hours.', okText: 'Mute' }))) return;
      if (socket && connected) socket.emit('mod_ban', { user_id: parseInt(node.dataset.user, 10), hours: 24, reason: 'Muted by a moderator' }, function (ack) { toast(ack.success ? 'Muted for 24 hours.' : ack.message, ack.success ? 'success' : 'danger'); });
      else toast('Muting needs the live connection. Use the moderation page instead.', 'warning');
    }
  });
  $('replyCancel').addEventListener('click', clearReply);

  $('blockBtn').addEventListener('click', async function () {
    var room = roomById(active); if (!room || !room.other_id) return;
    if (!(await confirmDanger({ title: 'Block this person?', message: 'You will not be able to message each other.', okText: 'Block' }))) return;
    var r = await api('POST', '/api/chat/block', { user_id: room.other_id, on: true });
    toast(r.message, r.success ? 'success' : 'danger');
  });

  /* ---------- room list + people search ---------- */
  $('roomList').addEventListener('click', function (e) { var b = e.target.closest('[data-room]'); if (b) openRoom(parseInt(b.dataset.room, 10)); });
  $('dmList').addEventListener('click', function (e) { var b = e.target.closest('[data-room]'); if (b) openRoom(parseInt(b.dataset.room, 10)); });
  $('chatBack').addEventListener('click', function () {
    $('chatWrap').classList.remove('in-room');
    if (socket && connected && active) socket.emit('leave_room', active);
    active = null; renderRooms();
  });

  var searchTimer = null;
  $('userSearch').addEventListener('input', function (e) {
    clearTimeout(searchTimer);
    var q = e.target.value.trim(); var box = $('userResults'); box.innerHTML = '';
    if (q.length < 2) return;
    searchTimer = setTimeout(async function () {
      var r = await api('GET', '/api/chat/users?q=' + encodeURIComponent(q));
      box.innerHTML = '';
      if (!r.success || !r.data.length) { box.append(el('div', 'small text-body-secondary px-2', 'Nobody found.')); return; }
      r.data.forEach(function (u) {
        var b = el('button', 'list-group-item list-group-item-action py-1 small', u.name + (u.role !== 'student' ? ' (' + u.role + ')' : '')); b.type = 'button';
        b.addEventListener('click', async function () {
          var d = await api('POST', '/api/chat/dm', { user_id: u.id });
          if (!d.success) { toast(d.message, 'danger'); return; }
          box.innerHTML = ''; $('userSearch').value = '';
          await refreshRooms(); openRoom(d.data.room_id);
        });
        box.append(b);
      });
    }, 300);
  });

  /* ---------- realtime + fallback ---------- */
  function setOffline(off) {
    $('connState').classList.toggle('d-none', !off);
    clearInterval(pollTimer);
    if (off) {
      pollTimer = setInterval(async function () {
        if (document.hidden) return;
        if (active) {
          var r = await api('GET', '/api/chat/rooms/' + active + '/messages?after=' + (lastId[active] || 0));
          if (r.success && r.data.length) append(r.data);
        }
      }, 5000);
    }
  }
  setInterval(function () { if (!document.hidden) refreshRooms(); }, 15000);

  if (window.io) {
    socket = window.io();
    socket.on('connect', function () { connected = true; setOffline(false); if (active) socket.emit('join_room', active); });
    socket.on('disconnect', function () { connected = false; setOffline(true); $('onlineCount').textContent = ''; });
    socket.on('connect_error', function () { connected = false; setOffline(true); });
    socket.on('message', function (m) {
      if (m.room_id === active) {
        append([m]);
        if (m.user_id !== cfg.me.id) api('POST', '/api/chat/rooms/' + active + '/read', { last_id: m.id });
      } else if (m.user_id !== cfg.me.id) {
        var r = roomById(m.room_id);
        if (r) { r.unread = (r.unread || 0) + 1; renderRooms(); } else refreshRooms();
      }
    });
    socket.on('message_deleted', function (d) {
      var n = document.querySelector('#chatLog [data-id="' + d.id + '"]');
      if (!n) return;
      var meta = n.querySelector('.meta');
      n.innerHTML = '';
      if (meta) n.append(meta);
      n.append(el('em', 'text-body-secondary', 'Message deleted'));
    });
    socket.on('presence', function (p) { if (p.room_id === active) $('onlineCount').textContent = p.count + ' online'; });
    socket.on('typing', function (t) {
      if (t.room_id !== active) return;
      $('typingNote').textContent = '· ' + t.name + ' is typing...';
      clearTimeout(typingHide); typingHide = setTimeout(function () { $('typingNote').textContent = ''; }, 2500);
    });
    socket.on('muted', function (d) { muted = true; $('chatInput').disabled = true; toast('You were muted until ' + d.until + '.', 'danger'); });
  } else { setOffline(true); }

  renderRooms();
  if (cfg.active) openRoom(cfg.active);
  else if (window.matchMedia('(min-width: 992px)').matches) {
    var firstRoom = rooms.filter(function (r) { return r.kind === 'room'; })[0];
    if (firstRoom) openRoom(firstRoom.id);
  }
})();
