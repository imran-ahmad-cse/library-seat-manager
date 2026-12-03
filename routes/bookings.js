'use strict';
// /api/bookings - create, cancel, extend, check in/out
const router = require('express').Router();
const { body } = require('express-validator');
const { wrap } = require('../middleware/errorHandler');
const { ok } = require('../utils/respond');
const { AppError, assertValid } = require('../utils/validators');
const D = require('../utils/dateHelpers');
const settingsService = require('../services/settingsService');
const bookings = require('../services/bookingService');

router.param('id', (req, res, next, value) => {
  if (!/^\d+$/.test(value)) return next(new AppError('Invalid booking id.'));
  req.bookingId = parseInt(value, 10);
  return next();
});

router.post(
  '/',
  [body('seat_id').isInt({ min: 1 }).withMessage('Please choose a seat.'), body('date').notEmpty().withMessage('Please choose a date.')],
  wrap(async (req, res) => {
    assertValid(req);
    const S = await settingsService.getSettings();
    const win = D.resolveWindow(req.body.date, { slot: req.body.slot, start: req.body.start, end: req.body.end }, S);
    const booking = await bookings.create({
      userId: req.session.user.id, seatId: parseInt(req.body.seat_id, 10), start: win.start, end: win.end, ip: req.ip,
    });
    ok(res, `Seat ${booking.seat_label} is booked!`, { id: booking.id, code: booking.code, redirect: `/bookings/${booking.id}/confirmation` });
  }),
);

// Must be declared before the /:id routes
router.post('/checkin-code', wrap(async (req, res) => {
  const b = await bookings.checkInByCode(req.body.code, req.session.user, req.ip);
  ok(res, `Checked in to seat ${b.seat_label}. Enjoy your study session!`, { id: b.id });
}));

router.post('/:id/cancel', wrap(async (req, res) => {
  const b = await bookings.cancel(req.bookingId, req.session.user, req.ip);
  ok(res, `Booking for seat ${b.seat_label} was cancelled.`, { id: b.id });
}));

router.post('/:id/extend', wrap(async (req, res) => {
  const b = await bookings.extend(req.bookingId, req.session.user, req.ip);
  ok(res, `Extended until ${D.dispTime(b.end_time)}.`, { id: b.id, end_time: b.end_time });
}));

router.post('/:id/checkin', wrap(async (req, res) => {
  const b = await bookings.checkIn(req.bookingId, req.session.user, req.ip);
  ok(res, `Checked in to seat ${b.seat_label}.`, { id: b.id });
}));

router.post('/:id/checkout', wrap(async (req, res) => {
  const b = await bookings.checkOut(req.bookingId, req.session.user, req.ip);
  ok(res, `Checked out of seat ${b.seat_label}. See you soon!`, { id: b.id });
}));

module.exports = router;
