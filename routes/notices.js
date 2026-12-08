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
const svc = require('../services/noticeService');
const seatService = require('../services/seatService');

const student = express.Router();
const admin = express.Router();
const api = express.Router();
const staff = requireRole('admin', 'staff');
const id = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };

student.get('/notices', requireLogin, wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 60);
  const type = String(req.query.type || '');
  const archive = req.query.archive === '1';
  const items = await svc.board(req.session.user, { q, type, archive });
  res.render('notices/board', { title: 'Notice board', items, q, type, archive, types: svc.TYPES });
}));

student.get('/notices/:id', requireLogin, wrap(async (req, res) => {
  const n = await svc.getForUser(req.session.user, id(req.params.id));
  if (!n) throw new AppError('Notice not found.', 404);
  await svc.markRead(req.session.user.id, n.id);
  res.render('notices/view', { title: n.title, n });
}));

student.post('/notices/:id/ack', requireLogin, wrap(async (req, res) => {
  const n = await svc.getForUser(req.session.user, id(req.params.id));
  if (!n) throw new AppError('Notice not found.', 404);
  await svc.markRead(req.session.user.id, n.id, true);
  req.flash('success', 'Thank you. Your acknowledgement was recorded.');
  res.redirect(`/notices/${n.id}`);
}));

api.post('/:id/read', wrap(async (req, res) => { await svc.markRead(req.session.user.id, id(req.params.id)); ok(res, 'Marked as read.'); }));
api.post('/:id/ack', wrap(async (req, res) => { await svc.markRead(req.session.user.id, id(req.params.id), true); ok(res, 'Acknowledged.'); }));
api.get('/', wrap(async (req, res) => ok(res, 'OK', await svc.board(req.session.user, { q: String(req.query.q || ''), type: String(req.query.type || ''), archive: false }))));

/* ---------------- staff / admin ---------------- */
admin.get('/notices', requireLogin, staff, wrap(async (req, res) => {
  const list = await db.query(
    `SELECT n.*, u.name AS author, (SELECT COUNT(*) FROM notice_reads r WHERE r.notice_id = n.id) AS read_count,
            (SELECT COUNT(*) FROM notice_reads r WHERE r.notice_id = n.id AND r.acked_at IS NOT NULL) AS acks
       FROM notices n LEFT JOIN users u ON u.id = n.created_by WHERE n.is_deleted = 0 ORDER BY n.pinned DESC, n.publish_at DESC LIMIT 100`);
  const [zones, holidays] = await Promise.all([seatService.listZones(), db.query('SELECT * FROM holidays WHERE hdate >= ? ORDER BY hdate', [D.todayStr()])]);
  res.render('admin/notices/index', { title: 'Notices', list, zones, holidays, types: svc.TYPES, now: D.nowStr() });
}));

admin.post('/notices', requireLogin, staff, ...upload('attachment', 'notices', { allowPdf: true }), wrap(async (req, res) => {
  try {
    await svc.create({ ...req.body, attachment: req.savedFile, pinned: req.body.pinned === 'on', ack_required: req.body.ack_required === 'on' }, req.session.user, req.ip);
    req.flash('success', 'Notice saved.');
  } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect('/admin/notices');
}));

admin.post('/notices/:id/delete', requireLogin, staff, wrap(async (req, res) => {
  await svc.remove(id(req.params.id), req.session.user, req.ip);
  req.flash('success', 'Notice deleted.'); res.redirect('/admin/notices');
}));

admin.get('/notices/:id/stats', requireLogin, staff, wrap(async (req, res) => {
  const s = await svc.stats(id(req.params.id));
  if (!s) throw new AppError('Notice not found.', 404);
  res.render('admin/notices/stats', { title: 'Notice reach', ...s });
}));

admin.post('/notices/:id/remind', requireLogin, staff, wrap(async (req, res) => {
  const n = await svc.remindUnread(id(req.params.id), req.session.user);
  req.flash('success', `${n} reminder${n === 1 ? '' : 's'} sent.`); res.redirect(`/admin/notices/${req.params.id}/stats`);
}));

admin.post('/holidays', requireLogin, staff, wrap(async (req, res) => {
  try {
    const r = await svc.addHoliday(req.body, req.session.user, req.ip);
    req.flash('success', `Holiday added.${r.cancelled ? ` ${r.cancelled} booking(s) were cancelled and students notified.` : ''}`);
  } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect('/admin/notices');
}));
admin.post('/holidays/:id/delete', requireLogin, staff, wrap(async (req, res) => {
  await svc.removeHoliday(id(req.params.id), req.session.user, req.ip);
  req.flash('success', 'Holiday removed.'); res.redirect('/admin/notices');
}));

module.exports = { student, admin, api };
