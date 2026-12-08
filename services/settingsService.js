'use strict';
const db = require('../config/db');

/**
 * Every admin-editable setting is described here once. The Settings page, the validation and the typed
 * getSettings() result are all generated from this list.  type: int | bool | text | time | select
 */
const FIELDS = [
  { key: 'open_time', group: 'Opening hours', label: 'Opens', type: 'time', def: '06:00' },
  { key: 'close_time', group: 'Opening hours', label: 'Closes', type: 'time', def: '23:00' },
  { key: 'allow_custom', group: 'Seat booking', label: 'Allow custom hourly ranges', type: 'bool', def: '1' },
  { key: 'require_approval', group: 'Seat booking', label: 'New sign-ups need admin approval', type: 'bool', def: '0' },
  { key: 'max_hours_per_day', group: 'Seat booking', label: 'Max hours per day', type: 'int', min: 1, max: 16, def: '6' },
  { key: 'max_advance_days', group: 'Seat booking', label: 'Max advance days', type: 'int', min: 0, max: 60, def: '7' },
  { key: 'grace_minutes', group: 'Seat booking', label: 'Grace period (min)', type: 'int', min: 1, max: 120, def: '15' },
  { key: 'checkin_early_minutes', group: 'Seat booking', label: 'Early check-in (min)', type: 'int', min: 0, max: 60, def: '10' },
  { key: 'strikes_before_ban', group: 'Seat booking', label: 'No-show strikes before ban', type: 'int', min: 1, max: 20, def: '3' },
  { key: 'ban_days', group: 'Seat booking', label: 'Ban length (days)', type: 'int', min: 1, max: 90, def: '3' },
  { key: 'extend_minutes', group: 'Seat booking', label: 'Extension length (min)', type: 'int', min: 15, max: 240, def: '60' },
  { key: 'qr_checkin_mode', group: 'Seat booking', label: 'QR check-in mode', type: 'select', options: ['off', 'optional', 'required'], def: 'optional',
    help: 'off = button/staff only, optional = QR, code, button or staff, required = QR/code only for students' },
  { key: 'block_booking_overdue', group: 'Seat booking', label: 'Block booking when fees are overdue', type: 'bool', def: '0' },
  { key: 'overdue_block_days', group: 'Seat booking', label: 'Overdue days before blocking', type: 'int', min: 1, max: 90, def: '7' },
  { key: 'late_minutes', group: 'Attendance', label: 'Mark "late" after (min from start)', type: 'int', min: 1, max: 120, def: '10' },
  { key: 'low_attendance_pct', group: 'Attendance', label: 'Low-attendance alert below (%)', type: 'int', min: 1, max: 100, def: '75' },
  { key: 'payee_name', group: 'Fees', label: 'UPI payee name', type: 'text', def: 'Library' },
  { key: 'upi_id', group: 'Fees', label: 'UPI ID', type: 'text', def: 'demo@upi' },
  { key: 'invoice_lead_days', group: 'Fees', label: 'Create invoice N days before due', type: 'int', min: 0, max: 30, def: '7' },
  { key: 'reminder_days', group: 'Fees', label: 'Remind N days before due', type: 'int', min: 1, max: 15, def: '3' },
  { key: 'discount_stacking', group: 'Discounts', label: 'Allow stacking several discounts', type: 'bool', def: '0' },
  { key: 'discount_max_pct', group: 'Discounts', label: 'Max total discount (% of base)', type: 'int', min: 1, max: 100, def: '50' },
  { key: 'staff_discount_pct', group: 'Discounts', label: 'Staff can give up to (%)', type: 'int', min: 0, max: 100, def: '10' },
  { key: 'staff_discount_amount', group: 'Discounts', label: 'Staff can give up to (INR flat)', type: 'int', min: 0, max: 100000, def: '500' },
  { key: 'discount_on_late_fee', group: 'Discounts', label: 'Discounts also reduce the late fee', type: 'bool', def: '0' },
  { key: 'sla_urgent', group: 'Complaints (SLA hours)', label: 'Urgent', type: 'int', min: 1, max: 720, def: '4' },
  { key: 'sla_high', group: 'Complaints (SLA hours)', label: 'High', type: 'int', min: 1, max: 720, def: '24' },
  { key: 'sla_normal', group: 'Complaints (SLA hours)', label: 'Normal', type: 'int', min: 1, max: 720, def: '72' },
  { key: 'sla_low', group: 'Complaints (SLA hours)', label: 'Low', type: 'int', min: 1, max: 720, def: '120' },
  { key: 'chat_student_dm', group: 'Chat and doubts', label: 'Allow student-to-student direct messages', type: 'bool', def: '1' },
  { key: 'chat_rate_per_min', group: 'Chat and doubts', label: 'Max messages per minute', type: 'int', min: 3, max: 120, def: '20' },
  { key: 'chat_retention_days', group: 'Chat and doubts', label: 'Keep chat messages (days)', type: 'int', min: 7, max: 3650, def: '90' },
  { key: 'chat_blocked_words', group: 'Chat and doubts', label: 'Blocked words (comma separated)', type: 'text', def: '' },
  { key: 'doubt_edit_minutes', group: 'Chat and doubts', label: 'Doubt edit/delete window (min)', type: 'int', min: 1, max: 1440, def: '30' },
];

const DEFAULT_SLOTS = JSON.stringify([
  { id: 'morning', name: 'Morning', start: '06:00', end: '12:00' },
  { id: 'afternoon', name: 'Afternoon', start: '12:00', end: '18:00' },
  { id: 'evening', name: 'Evening', start: '18:00', end: '23:00' },
]);

// key -> default string, used by the seed script
const DEFAULTS = { slots: DEFAULT_SLOTS };
FIELDS.forEach((f) => { DEFAULTS[f.key] = f.def; });

function parseSlots(raw) {
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}

/** Typed settings object (numbers, booleans, strings, slots array). */
async function getSettings(conn = null) {
  const rows = await db.run(conn, 'SELECT key_name, `value` FROM settings');
  const raw = { ...DEFAULTS };
  rows.forEach((r) => { raw[r.key_name] = r.value; });
  const out = { slots: parseSlots(raw.slots) };
  FIELDS.forEach((f) => {
    if (f.type === 'int') out[f.key] = Number(raw[f.key]);
    else if (f.type === 'bool') out[f.key] = raw[f.key] === '1';
    else out[f.key] = raw[f.key];
  });
  return out;
}

async function saveSettings(map) {
  for (const [key, value] of Object.entries(map)) {
    await db.query('INSERT INTO settings (key_name, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = ?', [key, String(value), String(value)]);
  }
}

module.exports = { FIELDS, DEFAULTS, getSettings, saveSettings };
