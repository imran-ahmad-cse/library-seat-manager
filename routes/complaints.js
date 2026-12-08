'use strict';
const express = require('express');
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { upload } = require('../middleware/upload');
const { AppError } = require('../utils/validators');
const { ok } = require('../utils/respond');
const svc = require('../services/complaintService');
const seatService = require('../services/seatService');

const student = express.Router();
const admin = express.Router();
const api = express.Router();
const staff = requireRole('admin', 'staff');
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const go = (to, fn) => wrap(async (req, res) => {
  try { const m = await fn(req, res); if (m) req.flash('success', m); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect(typeof to === 'function' ? to(req) : to);
});

student.get('/complaints', requireLogin, wrap(async (req, res) => {
  res.render('complaints/index', { title: 'My complaints', list: await svc.listFor(req.session.user.id) });
}));

const formData = async () => ({ categories: svc.CATEGORIES, priorities: svc.PRIORITIES, seats: await seatService.listAllSeats() });

student.get('/complaints/new', requireLogin, wrap(async (req, res) => {
  res.render('complaints/new', { title: 'New complaint', ...(await formData()), similar: null });
}));

student.post('/complaints', requireLogin, ...upload('photo', 'complaints'), wrap(async (req, res) => {
  const b = req.body;
  try {
    if (!b.confirm_new && svc.CATEGORIES[b.category]) {
      const seat = b.seat_id ? await db.query('SELECT id, zone_id FROM seats WHERE id = ?', [parseInt(b.seat_id, 10) || 0]) : [];
      const similar = await svc.findSimilar(b.category, seat[0] ? seat[0].id : null, seat[0] ? seat[0].zone_id : null);
      if (similar) return res.status(200).render('complaints/new', { title: 'New complaint', ...(await formData()), similar, old: b });
    }
    const id = await svc.create(req.session.user, { ...b, anonymous: b.anonymous === 'on' }, req.savedFile, req.ip);
    req.flash('success', 'Complaint submitted. We will keep you updated.');
    return res.redirect(`/complaints/${id}`);
  } catch (e) {
    if (!e.expose) throw e;
    return res.status(422).render('complaints/new', { title: 'New complaint', ...(await formData()), similar: null, old: b, errors: { form: e.message } });
  }
}));

student.get('/complaints/:id', requireLogin, wrap(async (req, res) => {
  const c = await svc.get(num(req.params.id), req.session.user);
  if (!c) throw new AppError('Complaint not found.', 404);
  res.render('complaints/view', { title: c.title, c, categories: svc.CATEGORIES, staffView: false });
}));
student.post('/complaints/:id/comment', requireLogin, go((req) => `/complaints/${req.params.id}`, async (req) => { await svc.addComment(num(req.params.id), req.session.user, req.body.body, false, req.ip); return 'Message sent.'; }));
student.post('/complaints/:id/reopen', requireLogin, go((req) => `/complaints/${req.params.id}`, async (req) => { await svc.reopen(num(req.params.id), req.session.user, req.ip); return 'Complaint reopened.'; }));
student.post('/complaints/:id/rate', requireLogin, go((req) => `/complaints/${req.params.id}`, async (req) => { await svc.rate(num(req.params.id), req.session.user, req.body.rating, req.body.comment); return 'Thank you for your feedback.'; }));
student.post('/complaints/:id/vote', requireLogin, go((req) => `/complaints/new`, async (req) => { await svc.vote(num(req.params.id), req.session.user); return 'Thanks. We added your "me too" to the existing complaint.'; }));

api.post('/:id/vote', wrap(async (req, res) => { await svc.vote(num(req.params.id), req.session.user); ok(res, 'Added your "me too".'); }));

/* ---------------- staff / admin ---------------- */
admin.get('/complaints', requireLogin, staff, wrap(async (req, res) => {
  const f = { q: String(req.query.q || '').trim().slice(0, 60), status: String(req.query.status || ''), priority: String(req.query.priority || ''), category: String(req.query.category || ''), page: Math.max(parseInt(req.query.page, 10) || 1, 1) };
  const [list, stats] = await Promise.all([svc.adminList(f), svc.stats()]);
  res.render('admin/complaints/index', { title: 'Complaints', ...list, stats, f, page: f.page, categories: svc.CATEGORIES, qs: new URLSearchParams({ q: f.q, status: f.status, priority: f.priority, category: f.category }).toString() });
}));

admin.get('/complaints/:id', requireLogin, staff, wrap(async (req, res) => {
  const c = await svc.get(num(req.params.id), req.session.user);
  if (!c) throw new AppError('Complaint not found.', 404);
  const team = await db.query("SELECT id, name FROM users WHERE role IN ('admin','staff') AND status = 'active' ORDER BY name");
  res.render('admin/complaints/view', { title: c.title, c, team, categories: svc.CATEGORIES, statuses: svc.STATUSES });
}));
const back = (req) => `/admin/complaints/${req.params.id}`;
admin.post('/complaints/:id/status', requireLogin, staff, go(back, async (req) => { await svc.setStatus(num(req.params.id), req.body.status, req.session.user, req.body.note, req.ip); return 'Status updated.'; }));
admin.post('/complaints/:id/assign', requireLogin, staff, go(back, async (req) => { await svc.assign(num(req.params.id), req.body.staff_id, req.session.user, req.ip); return 'Assigned.'; }));
admin.post('/complaints/:id/comment', requireLogin, staff, go(back, async (req) => { await svc.addComment(num(req.params.id), req.session.user, req.body.body, req.body.internal === 'on', req.ip); return 'Saved.'; }));
admin.post('/complaints/:id/delete', requireLogin, requireRole('admin'), go('/admin/complaints', async (req) => {
  await db.query('UPDATE complaints SET is_deleted = 1 WHERE id = ?', [num(req.params.id)]); return 'Complaint removed.';
}));

module.exports = { student, admin, api };
