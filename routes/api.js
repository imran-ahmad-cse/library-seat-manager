'use strict';
const express = require('express');
const { requireLogin } = require('../middleware/auth');
const { requireRole } = require('../middleware/roles');
const { wrap } = require('../middleware/errorHandler');
const { ok } = require('../utils/respond');
const { AppError } = require('../utils/validators');
const D = require('../utils/dateHelpers');
const settingsService = require('../services/settingsService');
const bookings = require('../services/bookingService');
const notifications = require('../services/notificationService');
const reports = require('../services/reportService');

module.exports = (mods) => {
  const router = express.Router();
  router.use(requireLogin);
  router.use('/seats', require('./seats'));
  router.use('/bookings', require('./bookings'));
  // module JSON endpoints: /api/chat/..., /api/notices/..., /api/discounts/..., /api/doubts/..., /api/complaints/...
  Object.entries(mods).forEach(([name, m]) => { if (m.api) router.use(`/${name}`, m.api); });

  router.post('/waitlist', wrap(async (req, res) => {
    const S = await settingsService.getSettings();
    const win = D.resolveWindow(req.body.date, { slot: req.body.slot, start: req.body.start, end: req.body.end }, S);
    const zoneId = req.body.zone_id ? parseInt(req.body.zone_id, 10) : null;
    await bookings.joinWaitlist({ userId: req.session.user.id, zoneId: zoneId || null, start: win.start, end: win.end });
    ok(res, "You're on the waitlist. We'll notify you as soon as a seat frees up.");
  }));

  router.get('/notifications', wrap(async (req, res) => {
    const limit = Math.min(parseInt(req.query.limit, 10) || 30, 100);
    const items = await notifications.list(req.session.user.id, limit);
    ok(res, 'OK', { items, unread: await notifications.unreadCount(req.session.user.id) });
  }));

  router.post('/notifications/read', wrap(async (req, res) => {
    await notifications.markRead(req.session.user.id, req.body.id ? parseInt(req.body.id, 10) : null);
    ok(res, 'Marked as read.', { unread: await notifications.unreadCount(req.session.user.id) });
  }));

  router.get('/admin/stats', requireRole('admin', 'staff'), wrap(async (req, res) => {
    ok(res, 'OK', await reports.dashboardStats());
  }));

  router.get('/admin/reports', requireRole('admin'), wrap(async (req, res) => {
    const to = D.isValidDate(req.query.to) ? req.query.to : D.todayStr();
    const from = D.isValidDate(req.query.from) ? req.query.from : D.fmtDate(D.addMinutes(new Date(), -6 * 24 * 60));
    if (from > to) throw new AppError('The start date must be before the end date.');
    const data = await reports.report(from, to);
    ok(res, 'OK', { ...data, rows: undefined });
  }));

  return router;
};
