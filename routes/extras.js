'use strict';
const express = require('express');
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { AppError } = require('../utils/validators');
const D = require('../utils/dateHelpers');
const svc = require('../services/extrasService');
const seatService = require('../services/seatService');
const receipts = require('../services/receiptService');

const student = express.Router();
const admin = express.Router();
const staff = requireRole('admin', 'staff');
const adminOnly = requireRole('admin');
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const go = (to, fn) => wrap(async (req, res) => {
  try { const m = await fn(req, res); if (m) req.flash('success', m); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect(typeof to === 'function' ? to(req) : to);
});

/* ---------------- everyone ---------------- */
student.get('/feedback', requireLogin, wrap(async (req, res) => res.render('extras/feedback', { title: 'Feedback' })));
student.post('/feedback', requireLogin, go('/feedback', async (req) => { await svc.addFeedback(req.session.user, req.body); return 'Thank you. Your feedback reached the library team.'; }));

student.get('/faq', requireLogin, wrap(async (req, res) => res.render('extras/faq', { title: 'Rules & FAQ', items: await svc.faqList() })));

student.get('/lost-found', requireLogin, wrap(async (req, res) => res.render('extras/lostfound', { title: 'Lost & Found', items: await svc.lfList() })));
student.post('/lost-found', requireLogin, go('/lost-found', async (req) => { await svc.lfAdd(req.session.user, req.body); return 'Posted on the board.'; }));
student.post('/lost-found/:id/returned', requireLogin, go('/lost-found', async (req) => { await svc.lfReturned(req.session.user, num(req.params.id)); return 'Marked as returned.'; }));

student.get('/seat-change', requireLogin, wrap(async (req, res) => {
  const u = req.session.user;
  const [bookings, seats, mine] = await Promise.all([
    db.query("SELECT b.id, b.start_time, b.end_time, s.label, z.name AS zone_name FROM bookings b JOIN seats s ON s.id = b.seat_id JOIN zones z ON z.id = s.zone_id WHERE b.user_id = ? AND b.status IN ('booked','checked_in') AND b.end_time > ? ORDER BY b.start_time", [u.id, D.nowStr()]),
    seatService.listAllSeats(),
    db.query('SELECT r.*, s.label, z.name AS zone_name FROM seat_change_requests r JOIN seats s ON s.id = r.to_seat_id JOIN zones z ON z.id = s.zone_id WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 10', [u.id]),
  ]);
  res.render('extras/seatchange', { title: 'Seat change', bookings, seats: seats.filter((s) => s.status === 'active'), mine });
}));
student.post('/seat-change', requireLogin, go('/seat-change', async (req) => { await svc.requestSeatChange(req.session.user, req.body); return 'Request sent. We will tell you what the team decides.'; }));

student.get('/id-card', requireLogin, wrap(async (req, res) => {
  const [u] = await db.query('SELECT id, name, email, role, member_no, emergency_contact FROM users WHERE id = ?', [req.session.user.id]);
  await receipts.idCard(res, u);
}));

/* ---------------- staff / admin ---------------- */
admin.get('/feedback', requireLogin, staff, wrap(async (req, res) => {
  const items = await db.query('SELECT f.*, u.name FROM feedback f JOIN users u ON u.id = f.user_id ORDER BY f.id DESC LIMIT 200');
  res.render('admin/feedback', { title: 'Feedback', items });
}));

admin.get('/faq', requireLogin, adminOnly, wrap(async (req, res) => res.render('admin/faq', { title: 'Edit rules & FAQ', items: await svc.faqList() })));
admin.post('/faq', requireLogin, adminOnly, go('/admin/faq', async (req) => { await svc.faqSave(req.session.user, req.body, req.ip); return 'Saved.'; }));
admin.post('/faq/:id/delete', requireLogin, adminOnly, go('/admin/faq', async (req) => { await svc.faqDelete(req.session.user, num(req.params.id), req.ip); return 'Deleted.'; }));

admin.get('/seat-changes', requireLogin, staff, wrap(async (req, res) => {
  const list = await db.query(
    `SELECT r.*, u.name, b.start_time, b.end_time, os.label AS from_label, ns.label AS to_label, oz.name AS from_zone, nz.name AS to_zone
       FROM seat_change_requests r JOIN users u ON u.id = r.user_id JOIN bookings b ON b.id = r.booking_id JOIN seats os ON os.id = b.seat_id JOIN zones oz ON oz.id = os.zone_id
       JOIN seats ns ON ns.id = r.to_seat_id JOIN zones nz ON nz.id = ns.zone_id ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT 100`);
  res.render('admin/seatchanges', { title: 'Seat change requests', list });
}));
admin.post('/seat-changes/:id', requireLogin, staff, go('/admin/seat-changes', async (req) => {
  await svc.reviewSeatChange(req.session.user, num(req.params.id), req.body.decision === 'approve', req.body.note, req.ip);
  return req.body.decision === 'approve' ? 'Seat changed.' : 'Request declined.';
}));

admin.get('/visitors', requireLogin, staff, wrap(async (req, res) => {
  res.render('admin/visitors', { title: 'Visitors', items: await db.query('SELECT v.*, u.name AS by_name FROM visitors v LEFT JOIN users u ON u.id = v.created_by ORDER BY v.id DESC LIMIT 100') });
}));
admin.post('/visitors', requireLogin, staff, go('/admin/visitors', async (req) => { await svc.visitorIn(req.session.user, req.body); return 'Visitor signed in.'; }));
admin.post('/visitors/:id/out', requireLogin, staff, go('/admin/visitors', async (req) => { await db.query('UPDATE visitors SET out_time = ? WHERE id = ? AND out_time IS NULL', [D.nowStr(), num(req.params.id)]); return 'Visitor signed out.'; }));

admin.get('/audit', requireLogin, adminOnly, wrap(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const q = String(req.query.q || '').trim().slice(0, 60);
  const where = q ? 'WHERE a.action LIKE ? OR a.entity LIKE ? OR a.details LIKE ? OR u.name LIKE ?' : '';
  const p = q ? Array(4).fill(`%${q}%`) : [];
  const [{ n }] = await db.query(`SELECT COUNT(*) AS n FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${where}`, p);
  const rows = await db.query(`SELECT a.*, u.name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${where} ORDER BY a.id DESC LIMIT 25 OFFSET ?`, [...p, (page - 1) * 25]);
  res.render('admin/audit', { title: 'Audit log', rows, q, page, pages: Math.max(Math.ceil(n / 25), 1), qs: new URLSearchParams({ q }).toString() });
}));

admin.get('/export/:type', requireLogin, staff, wrap(async (req, res) => {
  const def = svc.EXPORTS[req.params.type];
  if (!def) throw new AppError('Unknown export.', 404);
  if (def.admin && req.session.user.role !== 'admin') throw new AppError('You do not have permission to export this.', 403);
  const to = D.isValidDate(req.query.to) ? req.query.to : D.todayStr();
  const from = D.isValidDate(req.query.from) ? req.query.from : `${to.slice(0, 7)}-01`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}_${from}_to_${to}.csv"`);
  res.send(await svc.exportCsv(req.params.type, from, to));
}));

module.exports = { student, admin };
