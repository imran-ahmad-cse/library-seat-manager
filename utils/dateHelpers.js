'use strict';
// All dates are handled as LOCAL server time and stored as 'YYYY-MM-DD HH:mm:ss' strings.
const { AppError } = require('./validators');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');

const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDateTime = (d) => `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const todayStr = () => fmtDate(new Date());
const nowStr = () => fmtDateTime(new Date());
const addMinutes = (d, m) => new Date(d.getTime() + m * 60000);

function parseDT(s) {
  if (s instanceof Date) return new Date(s.getTime());
  const [d, t = '00:00:00'] = String(s).trim().replace('T', ' ').split(' ');
  const [y, m, da] = d.split('-').map(Number);
  const [h = 0, mi = 0, se = 0] = t.split(':').map(Number);
  return new Date(y, m - 1, da, h, mi, se);
}

function isValidDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    && fmtDate(parseDT(`${s} 00:00:00`)) === s;
}

function time12(d) {
  let h = d.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${pad(h)}:${pad(d.getMinutes())} ${ap}`;
}
const dispDate = (s) => { const d = parseDT(s); return `${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
const dispTime = (s) => time12(parseDT(s));
const dispDateTime = (s) => `${dispDate(s)}, ${dispTime(s)}`;

/**
 * Convert a date + slot (or custom start/end "HH:mm") into a concrete booking window.
 * Throws AppError for anything invalid.
 */
function resolveWindow(date, { slot, start, end }, settings) {
  if (!isValidDate(date)) throw new AppError('Please choose a valid date.');
  let st; let en; let label;
  if (slot && slot !== 'custom') {
    const s = settings.slots.find((x) => x.id === slot);
    if (!s) throw new AppError('Unknown time slot.');
    st = s.start; en = s.end; label = s.name;
  } else {
    if (!settings.allow_custom) throw new AppError('Custom time ranges are turned off by the library.');
    st = start; en = end; label = 'Custom';
  }
  const re = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!re.test(st || '') || !re.test(en || '')) throw new AppError('Please choose a valid start and end time.');
  const a = parseDT(`${date} ${st}:00`);
  const b = parseDT(`${date} ${en}:00`);
  if (b <= a) throw new AppError('End time must be after the start time.');
  return { start: fmtDateTime(a), end: fmtDateTime(b), label: `${label} (${st} - ${en})` };
}

module.exports = {
  pad, fmtDate, fmtDateTime, todayStr, nowStr, addMinutes, parseDT, isValidDate,
  time12, dispDate, dispTime, dispDateTime, resolveWindow,
};
