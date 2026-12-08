'use strict';
// Runs every minute: auto-release no-shows, auto-complete overstays, send reminders, tidy the waitlist.
const cron = require('node-cron');
const bookings = require('../services/bookingService');
const fees = require('../services/feeService');
const attendance = require('../services/attendanceService');
const complaints = require('../services/complaintService');
const notices = require('../services/noticeService');
const chat = require('../services/chatService');
const notifications = require('../services/notificationService');
const db = require('../config/db');
const D = require('../utils/dateHelpers');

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

let lastDaily = '';
/** Runs once per day shortly after midnight and once more at startup if it has not run today. */
async function daily() {
  const today = D.todayStr();
  if (lastDaily === today) return;
  lastDaily = today;
  const yesterday = D.fmtDate(D.addMinutes(new Date(), -24 * 60));
  const step = async (name, fn) => { try { await fn(); } catch (e) { console.error(`[daily] ${name} failed:`, e.message); } };
  await step('invoices', () => fees.runInvoiceGeneration());
  await step('overdue', () => fees.refreshOverdue());
  await step('fee reminders', () => fees.sendReminders());
  await step('attendance close-out', () => attendance.closeOutDay(yesterday));
  await step('low attendance', () => attendance.lowAttendanceAlerts());
  await step('complaint escalation', () => complaints.escalate());
  await step('chat purge', () => chat.purgeOld());
  await step('digest', async () => {
    const [p] = await db.query("SELECT COUNT(*) AS n FROM fee_payments WHERE status = 'pending'");
    const [c] = await db.query("SELECT COUNT(*) AS n FROM complaints WHERE is_deleted = 0 AND status IN ('open','assigned','in_progress','reopened') AND sla_due < ?", [D.nowStr()]);
    const tomorrow = D.fmtDate(D.addMinutes(new Date(), 24 * 60));
    const [h] = await db.query('SELECT title FROM holidays WHERE hdate = ? AND htype = ?', [tomorrow, 'closed']);
    await notifications.notifyStaff('info', 'Daily digest', `${p.n} payment(s) to verify, ${c.n} complaint(s) past SLA${h ? `, library closed tomorrow (${h.title})` : ''}.`, '/admin');
  });
}

function start() {
  cron.schedule('* * * * *', async () => { await tick(); try { await notices.publishScheduled(); } catch (e) { console.error('[scheduler] notices:', e.message); } });
  cron.schedule('5 0 * * *', daily);
  daily();
  tick(); // catch up straight away after a restart
  console.log('[scheduler] started (every minute)');
}

module.exports = { start, tick };
