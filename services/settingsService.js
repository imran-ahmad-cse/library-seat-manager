'use strict';
const db = require('../config/db');

// Defaults are written to the DB by the seed script; admins edit them on the Settings page.
const DEFAULTS = {
  slots: JSON.stringify([
    { id: 'morning', name: 'Morning', start: '06:00', end: '12:00' },
    { id: 'afternoon', name: 'Afternoon', start: '12:00', end: '18:00' },
    { id: 'evening', name: 'Evening', start: '18:00', end: '23:00' },
  ]),
  allow_custom: '1',
  require_approval: '0',
  open_time: '06:00',
  close_time: '23:00',
  max_hours_per_day: '6',
  max_advance_days: '7',
  grace_minutes: '15',
  strikes_before_ban: '3',
  ban_days: '3',
  checkin_early_minutes: '10',
  extend_minutes: '60',
};

function parseSlots(raw) {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

/** Returns typed settings. Pass a transaction connection to read inside a transaction. */
async function getSettings(conn = null) {
  const rows = await db.run(conn, 'SELECT key_name, `value` FROM settings');
  const raw = { ...DEFAULTS };
  rows.forEach((r) => { raw[r.key_name] = r.value; });
  const num = (k) => Number(raw[k]);
  return {
    slots: parseSlots(raw.slots),
    allow_custom: raw.allow_custom === '1',
    require_approval: raw.require_approval === '1',
    open_time: raw.open_time,
    close_time: raw.close_time,
    max_hours_per_day: num('max_hours_per_day'),
    max_advance_days: num('max_advance_days'),
    grace_minutes: num('grace_minutes'),
    strikes_before_ban: num('strikes_before_ban'),
    ban_days: num('ban_days'),
    checkin_early_minutes: num('checkin_early_minutes'),
    extend_minutes: num('extend_minutes'),
  };
}

/** Save a { key: stringValue } map. */
async function saveSettings(map) {
  for (const [key, value] of Object.entries(map)) {
    await db.query(
      'INSERT INTO settings (key_name, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = ?',
      [key, String(value), String(value)],
    );
  }
}

module.exports = { DEFAULTS, getSettings, saveSettings };
