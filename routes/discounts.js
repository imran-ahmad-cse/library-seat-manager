'use strict';
const express = require('express');
const db = require('../config/db');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { AppError } = require('../utils/validators');
const { ok } = require('../utils/respond');
const D = require('../utils/dateHelpers');
const svc = require('../services/discountService');
const settingsService = require('../services/settingsService');

const admin = express.Router();
const api = express.Router();
const adminOnly = requireRole('admin');
const staff = requireRole('admin', 'staff');
const num = (v) => { if (!/^\d+$/.test(String(v))) throw new AppError('Not found.', 404); return parseInt(v, 10); };
const go = (to, fn) => wrap(async (req, res) => {
  try { const m = await fn(req, res); if (m) req.flash('success', m); } catch (e) { if (!e.expose) throw e; req.flash('danger', e.message); }
  res.redirect(typeof to === 'function' ? to(req) : to);
});

admin.get('/discounts', requireLogin, adminOnly, wrap(async (req, res) => {
  const [data, plans, S] = await Promise.all([svc.list(), db.query('SELECT id, name FROM fee_plans ORDER BY name'), settingsService.getSettings()]);
  res.render('admin/fees/discounts', { title: 'Discounts', ...data, plans, S, today: D.todayStr() });
}));
admin.post('/discounts', requireLogin, adminOnly, go('/admin/discounts', async (req) => {
  await svc.create({ ...req.body, is_public: req.body.is_public === 'on' }, req.session.user, req.ip); return 'Discount created.';
}));
admin.post('/discounts/:id/:action', requireLogin, adminOnly, go('/admin/discounts', async (req) => {
  await svc.setStatus(num(req.params.id), req.params.action, req.session.user, req.ip); return 'Discount updated.';
}));
admin.post('/discounts/student/:id/revoke', requireLogin, adminOnly, go('/admin/discounts', async (req) => {
  await svc.revokeStudent(num(req.params.id), req.session.user, req.ip); return 'Student discount revoked.';
}));
// Staff may propose a manual discount for one student (above the staff limit it waits for admin approval).
admin.post('/discounts/assign', requireLogin, staff, go((req) => (req.body.back && req.body.back.startsWith('/admin/') ? req.body.back : '/admin/fees'), async (req) => {
  const r = await svc.assignToStudent({ ...req.body, once: req.body.once === 'on' }, req.session.user, req.ip);
  return r.pending ? `Discount for ${r.student} is above your limit and waits for admin approval.` : `Discount added for ${r.student}. It applies to their next invoice.`;
}));

// Live preview used by the pay page: POST /api/discounts/validate { invoice_id, coupon }
api.post('/validate', wrap(async (req, res) => {
  const [inv] = await db.query('SELECT * FROM fee_invoices WHERE id = ? AND user_id = ?', [num(req.body.invoice_id), req.session.user.id]);
  if (!inv) throw new AppError('Invoice not found.', 404);
  const pv = await svc.preview(null, inv, { coupon: String(req.body.coupon || '').trim() });
  ok(res, `Coupon applied. You pay INR ${pv.payable}.`, { payable: pv.payable, discount: pv.discount, lines: pv.lines });
}));

module.exports = { admin, api };
