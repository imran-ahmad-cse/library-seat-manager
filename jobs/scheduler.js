'use strict';
// Runs every minute: auto-release no-shows, auto-complete overstays, send reminders, tidy the waitlist.
const cron = require('node-cron');
const bookings = require('../services/bookingService');

let running = false;

async function tick() {
  if (running) return; // never overlap two runs
  running = true;
  try {
    await bookings.processNoShows();
    await bookings.processOverstays();
    await bookings.sendReminders();
    await bookings.expireWaitlist();
  } catch (err) {
    console.error('[scheduler] job failed:', err);
  } finally {
    running = false;
  }
}

function start() {
  cron.schedule('* * * * *', tick);
  tick(); // catch up straight away after a restart
  console.log('[scheduler] started (every minute)');
}

module.exports = { start, tick };
