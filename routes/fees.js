'use strict';
const express = require('express');
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { upload } = require('../middleware/upload');
const { AppError } = require('../utils/validators');
const { upiLink, upiQr } = require('../utils/upi');
const D = require('../utils/dateHelpers');
const svc = require('../services/feeService');
const discounts = require('../services/discountService');
const receipts = require('../services/receiptService');
const settingsService = require('../services/settingsService');

const student = express.Router();
const admin = express.Router();
const staff = requireRole('admin', 'staff');
const adminOnly = requireRole('admin');
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const go = (to, ok, fn) => wrap(async (req, res) => {
  try { const m = await fn(req, res); if (m) req.flash('success', m); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect(typeof to === 'function' ? to(req) : to);
});

/* ---------------- student ---------------- */
student.get('/fees', requireLogin, wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  const uid = req.session.user.id;
  const [summary, invoices, payments, offers] = await Promise.all([
    svc.dueSummary(uid, S), svc.invoicesFor(uid, S),
    db.query("SELECT p.*, i.invoice_no FROM fee_payments p JOIN fee_invoices i ON i.id = p.invoice_id WHERE p.user_id = ? ORDER BY p.id DESC LIMIT 30", [uid]),
    db.query("SELECT name, code, dtype, value, valid_to FROM fee_discounts WHERE kind = 'coupon' AND is_public = 1 AND status = 'active' AND approval = 'approved' AND (valid_to IS NULL OR valid_to >= ?) ORDER BY id DESC", [D.todayStr()]),
  ]);
  res.render('fees/index', { title: 'My fees', S, summary, invoices, payments, offers });
}));

student.get('/fees/pay/:id', requireLogin, wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  const [inv] = await db.query('SELECT * FROM fee_invoices WHERE id = ? AND user_id = ?', [num(req.params.id), req.session.user.id]);
  if (!inv) throw new AppError('Invoice not found.', 404);
  const detail = await svc.invoiceDetail(inv.id, S);
  const coupon = String(req.query.coupon || '').trim().toUpperCase().slice(0, 20);
  let pv; let couponError = null;
  try { pv = await discounts.preview(null, inv, { coupon, S }); } catch (e) { if (!e.expose) throw e; couponError = e.message; pv = await discounts.preview(null, inv, { S }); }
  let amount = pv.payable;
  if (req.query.amount && Number(req.query.amount) > 0 && discounts.toP(req.query.amount) <= pv.payableP) amount = Number(req.query.amount).toFixed(2);
  let qr = null; let link = null;
  if (['due', 'partial', 'overdue'].includes(inv.status) && pv.payableP > 0) {
    link = upiLink({ pa: S.upi_id, pn: S.payee_name, am: amount, tn: detail.inv.invoice_no });
    qr = await upiQr(link);
  }
  res.render('fees/pay', { title: 'Pay fees', S, detail, pv, coupon: couponError ? '' : coupon, couponError, amount, qr, link });
}));

student.post('/fees/pay/:id', requireLogin, ...upload('screenshot', 'payments', { required: true }), wrap(async (req, res) => {
  const id = num(req.params.id);
  try {
    await svc.submitStudentPayment({ user: req.session.user, invoiceId: id, amount: req.body.amount, utr: req.body.utr, screenshot: req.savedFile, coupon: req.body.coupon });
    req.flash('success', 'Payment submitted. We will verify it shortly and notify you.');
    res.redirect('/fees');
  } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); res.redirect(`/fees/pay/${id}`); }
}));

student.get('/fees/receipt/:id', requireLogin, wrap(async (req, res) => receipts.receipt(res, num(req.params.id), req.session.user)));

/* ---------------- staff / admin ---------------- */
admin.get('/fees', requireLogin, staff, wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  const q = String(req.query.q || '').trim().slice(0, 60);
  const status = String(req.query.status || '');
  const [pending, dues] = await Promise.all([
    db.query(`SELECT p.*, u.name AS student, i.invoice_no FROM fee_payments p JOIN users u ON u.id = p.user_id JOIN fee_invoices i ON i.id = p.invoice_id WHERE p.status = 'pending' ORDER BY p.created_at`),
    svc.dues({ q, status }, S),
  ]);
  const totalDue = discounts.fromP(dues.reduce((a, d) => a + d.dueP, 0));
  res.render('admin/fees/index', { title: 'Fees', S, pending, dues, q, status, totalDue, now: D.nowStr() });
}));

admin.get('/fees/plans', requireLogin, staff, wrap(async (req, res) => {
  const [plans, students] = await Promise.all([
    db.query('SELECT p.*, (SELECT COUNT(*) FROM student_fee_plans s WHERE s.plan_id = p.id AND s.is_active = 1) AS members FROM fee_plans p ORDER BY p.is_active DESC, p.id DESC'),
    db.query("SELECT id, name, email, member_no FROM users WHERE role = 'student' AND status = 'active' ORDER BY name"),
  ]);
  res.render('admin/fees/plans', { title: 'Fee plans', plans, students, today: D.todayStr() });
}));
admin.post('/fees/plans', requireLogin, adminOnly, go('/admin/fees/plans', null, async (req) => { await svc.createPlan(req.body, req.session.user, req.ip); return 'Fee plan created.'; }));
admin.post('/fees/plans/:id/toggle', requireLogin, adminOnly, go('/admin/fees/plans', null, async (req) => {
  await db.query('UPDATE fee_plans SET is_active = 1 - is_active WHERE id = ?', [num(req.params.id)]); return 'Plan updated.';
}));
admin.post('/fees/assign', requireLogin, staff, go('/admin/fees/plans', null, async (req) => {
  const r = await svc.assignPlan(req.body, req.session.user, req.ip); return `Plan assigned to ${r.student} and the first invoice was created.`;
}));

admin.get('/fees/payments/:id', requireLogin, staff, wrap(async (req, res) => {
  const [p] = await db.query(`SELECT p.*, u.name AS student, u.email, r.name AS reviewer FROM fee_payments p JOIN users u ON u.id = p.user_id LEFT JOIN users r ON r.id = p.reviewed_by WHERE p.id = ?`, [num(req.params.id)]);
  if (!p) throw new AppError('Payment not found.', 404);
  const S = await settingsService.getSettings();
  const detail = await svc.invoiceDetail(p.invoice_id, S);
  const [dupe] = p.utr ? await db.query('SELECT COUNT(*) AS n FROM fee_payments WHERE utr = ? AND id <> ?', [p.utr, p.id]) : [{ n: 0 }];
  let pv = null;
  if (p.status === 'pending') { try { pv = await discounts.preview(null, detail.inv, { coupon: p.coupon_code || '', asOf: p.created_at.slice(0, 10), S }); } catch (e) { if (!e.expose) throw e; pv = { error: e.message }; } }
  res.render('admin/fees/review', { title: 'Review payment', p, detail, dupes: dupe.n, pv, S });
}));
admin.post('/fees/payments/:id/approve', requireLogin, staff, wrap(async (req, res) => {
  const id = num(req.params.id);
  try { const r = await svc.approve(id, req.session.user, req.body.amount, req.ip); req.flash('success', `Approved INR ${discounts.fromP(r.appliedP)}.${r.capped ? ' The amount was reduced to what was due.' : ''}`); res.redirect('/admin/fees'); }
  catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); res.redirect(`/admin/fees/payments/${id}`); }
}));
admin.post('/fees/payments/:id/reject', requireLogin, staff, wrap(async (req, res) => {
  const id = num(req.params.id);
  try { await svc.reject(id, req.body.reason, req.session.user, req.ip); req.flash('success', 'Payment rejected and the student was notified.'); res.redirect('/admin/fees'); }
  catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); res.redirect(`/admin/fees/payments/${id}`); }
}));

admin.get('/fees/invoice/:id', requireLogin, staff, wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  const detail = await svc.invoiceDetail(num(req.params.id), S);
  if (!detail) throw new AppError('Invoice not found.', 404);
  res.render('admin/fees/invoice', { title: detail.inv.invoice_no, S, ...detail });
}));
admin.post('/fees/invoice/:id/record', requireLogin, staff, go((req) => `/admin/fees/invoice/${req.params.id}`, null, async (req) => {
  const r = await svc.recordPayment({ invoiceId: num(req.params.id), amount: req.body.amount, method: req.body.method, reference: req.body.reference, coupon: req.body.coupon, actor: req.session.user, ip: req.ip });
  return `Payment of INR ${discounts.fromP(r.appliedP)} recorded.${r.capped ? ' (Reduced to the amount due.)' : ''}`;
}));
admin.post('/fees/invoice/:id/adjust', requireLogin, adminOnly, go((req) => `/admin/fees/invoice/${req.params.id}`, null, async (req) => {
  await svc.adjust({ invoiceId: num(req.params.id), type: req.body.type, amount: req.body.amount, reason: req.body.reason, actor: req.session.user, ip: req.ip }); return 'Adjustment saved.';
}));

admin.get('/fees/student/:id', requireLogin, staff, wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  const [u] = await db.query('SELECT id, name, email, member_no FROM users WHERE id = ?', [num(req.params.id)]);
  if (!u) throw new AppError('Student not found.', 404);
  const [invoices, payments, sds] = await Promise.all([
    svc.invoicesFor(u.id, S),
    db.query("SELECT p.*, i.invoice_no FROM fee_payments p JOIN fee_invoices i ON i.id = p.invoice_id WHERE p.user_id = ? ORDER BY p.id DESC", [u.id]),
    db.query("SELECT sd.*, d.dtype, d.value FROM student_discounts sd JOIN fee_discounts d ON d.id = sd.discount_id WHERE sd.user_id = ? ORDER BY sd.id DESC", [u.id]),
  ]);
  const ledger = [
    ...invoices.map((i) => ({ at: i.created_at, kind: 'Invoice', ref: i.invoice_no, debit: i.total, credit: null, link: `/admin/fees/invoice/${i.id}` })),
    ...payments.filter((p) => p.status === 'approved').map((p) => ({ at: p.reviewed_at || p.created_at, kind: `Payment (${p.method})`, ref: p.receipt_no, debit: null, credit: p.amount, link: `/fees/receipt/${p.id}` })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  res.render('admin/fees/student', { title: u.name, u, invoices, ledger, sds, S });
}));

admin.get('/fees/report', requireLogin, adminOnly, wrap(async (req, res) => {
  const to = D.isValidDate(req.query.to) ? req.query.to : D.todayStr();
  const from = D.isValidDate(req.query.from) ? req.query.from : `${to.slice(0, 7)}-01`;
  res.render('admin/fees/report', { title: 'Fee reports', r: await svc.report(from, to) });
}));

module.exports = { student, admin };
