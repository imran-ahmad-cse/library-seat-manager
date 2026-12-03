'use strict';
// GET /api/seats?date=YYYY-MM-DD&slot=morning|afternoon|evening|custom[&start=HH:mm&end=HH:mm][&zone=ID]
const router = require('express').Router();
const { wrap } = require('../middleware/errorHandler');
const { ok } = require('../utils/respond');
const D = require('../utils/dateHelpers');
const settingsService = require('../services/settingsService');
const seatService = require('../services/seatService');

router.get('/', wrap(async (req, res) => {
  const S = await settingsService.getSettings();
  const date = String(req.query.date || D.todayStr());
  const win = D.resolveWindow(date, { slot: req.query.slot, start: req.query.start, end: req.query.end }, S);
  const zoneId = req.query.zone && req.query.zone !== 'all' ? parseInt(req.query.zone, 10) || null : null;
  const user = req.session.user;
  const seats = await seatService.getSeatsWithStatus({
    start: win.start, end: win.end, zoneId, userId: user.id, includeUser: ['admin', 'staff'].includes(user.role),
  });
  ok(res, 'Seats loaded.', { window: win, seats, summary: seatService.summarize(seats) });
}));

module.exports = router;
