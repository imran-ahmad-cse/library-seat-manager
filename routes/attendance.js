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
const svc = require('../services/attendanceService');
const seatService = require('../services/seatService');
const settingsService = require('../services/settingsService');

const student = express.Router();
const admin = express.Router();
const api = express.Router();
const staff = requireRole('admin', 'staff');
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const guard = (fn) => wrap(async (req, res, next) => { try { await fn(req, res, next); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); res.redirect('back'); } });

student.get('/attendance', requireLogin, wrap(async (req, res) => {
  const uid = req.session.user.id;
  const [month, streak, S, leaves, board] = await Promise.all([
    svc.monthFor(uid, String(req.query.month || '')), svc.streak(uid), settingsService.getSettings(),
    db.query('SELECT * FROM leave_requests WHERE user_id = ? ORDER BY id DESC LIMIT 20', [uid]),
    svc.leaderboard(D.todayStr().slice(0, 7)),
  ]);
  const [me] = await db.query('SELECT leaderboard_opt FROM users WHERE id = ?', [uid]);
  const prev = new Date(month.y, month.mo - 2, 1); const next = new Date(month.y, month.mo, 1);
  res.render('attendance/index', {
    title: 'Attendance', month, streak, S, leaves, board, optIn: !!me.leaderboard_opt,
    prev: D.fmtDate(prev).slice(0, 7), next: D.fmtDate(next).slice(0, 7), today: D.todayStr(),
  });
}));

student.post('/attendance/leave', requireLogin, ...upload('attachment', 'leave', { allowPdf: true }), guard(async (req, res) => {
  await svc.requestLeave(req.session.user.id, { ...req.body, attachment: req.savedFile });
  req.flash('success', 'Leave request sent. You will be notified when it is reviewed.');
  res.redirect('/attendance');
}));

student.post('/attendance/leaderboard', requireLogin, wrap(async (req, res) => {
  await db.query('UPDATE users SET leaderboard_opt = ? WHERE id = ?', [req.body.opt === '1' ? 1 : 0, req.session.user.id]);
  req.flash('success', req.body.opt === '1' ? 'You now appear on the study-hours leaderboard.' : 'You were removed from the leaderboard.');
  res.redirect('/attendance');
}));

api.get('/mine', wrap(async (req, res) => ok(res, 'OK', await svc.monthFor(req.session.user.id, String(req.query.month || '')))));

/* ---------------- staff / admin ---------------- */
admin.get('/attendance', requireLogin, staff, wrap(async (req, res) => {
  const date = D.isValidDate(req.query.date) ? req.query.date : D.todayStr();
  const zoneId = parseInt(req.query.zone, 10) || null;
  const [rows, zones] = await Promise.all([svc.board(date, zoneId), seatService.listZones()]);
  const counts = { present: 0, late: 0, absent: 0, leave: 0, none: 0 };
  rows.forEach((r) => { counts[r.status || 'none'] += 1; });
  res.render('admin/attendance/board', { title: 'Attendance board', rows, zones, date, zoneId, counts });
}));

admin.post('/attendance/mark', requireLogin, staff, guard(async (req, res) => {
  const n = await svc.markManual(req.body.date, req.body.s, req.body.reason, req.session.user, req.ip);
  req.flash('success', `Attendance saved for ${n} student${n === 1 ? '' : 's'}.`);
  res.redirect(`/admin/attendance?date=${req.body.date}${req.body.zone ? `&zone=${req.body.zone}` : ''}`);
}));

admin.get('/attendance/leaves', requireLogin, staff, wrap(async (req, res) => {
  const list = await db.query(
    `SELECT l.*, u.name, u.email FROM leave_requests l JOIN users u ON u.id = l.user_id ORDER BY (l.status = 'pending') DESC, l.id DESC LIMIT 100`);
  res.render('admin/attendance/leaves', { title: 'Leave requests', list });
}));

admin.post('/attendance/leaves/:id', requireLogin, staff, guard(async (req, res) => {
  await svc.reviewLeave(num(req.params.id), req.body.decision === 'approve', req.body.note, req.session.user, req.ip);
  req.flash('success', req.body.decision === 'approve' ? 'Leave approved.' : 'Leave rejected.');
  res.redirect('/admin/attendance/leaves');
}));

admin.get('/attendance/report', requireLogin, staff, wrap(async (req, res) => {
  const report = await svc.monthlyReport(String(req.query.month || ''));
  const S = await settingsService.getSettings();
  res.render('admin/attendance/report', { title: 'Attendance report', report, S });
}));

admin.get('/attendance/student/:id', requireLogin, staff, wrap(async (req, res) => {
  const id = num(req.params.id);
  const [u] = await db.query('SELECT id, name, email, member_no FROM users WHERE id = ?', [id]);
  if (!u) throw new AppError('Student not found.', 404);
  const month = await svc.monthFor(id, String(req.query.month || ''));
  const prev = new Date(month.y, month.mo - 2, 1); const next = new Date(month.y, month.mo, 1);
  res.render('admin/attendance/student', { title: u.name, u, month, streak: await svc.streak(id), prev: D.fmtDate(prev).slice(0, 7), next: D.fmtDate(next).slice(0, 7) });
}));

module.exports = { student, admin, api };
