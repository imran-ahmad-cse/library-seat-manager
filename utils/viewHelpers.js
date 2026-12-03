'use strict';
// Helpers exposed to every EJS template as `fmt`.
const D = require('./dateHelpers');

// [bootstrap colour, label, icon] - the icon is included so meaning is never colour-only.
const BADGES = {
  booked: ['primary', 'Booked', 'calendar-check'],
  checked_in: ['success', 'Checked in', 'check-circle-fill'],
  completed: ['secondary', 'Completed', 'check2-all'],
  cancelled: ['danger', 'Cancelled', 'x-circle-fill'],
  no_show: ['danger', 'No-show', 'person-x-fill'],
  waiting: ['info', 'Waiting', 'hourglass-split'],
  notified: ['warning', 'Notified', 'bell-fill'],
  fulfilled: ['success', 'Fulfilled', 'check-circle-fill'],
  active: ['success', 'Active', 'check-circle-fill'],
  pending: ['warning', 'Pending approval', 'hourglass-split'],
  suspended: ['danger', 'Suspended', 'slash-circle-fill'],
  blocked: ['secondary', 'Blocked', 'lock-fill'],
  reserved: ['warning', 'Reserved', 'bookmark-fill'],
  admin: ['danger', 'Admin', 'shield-lock-fill'],
  staff: ['info', 'Staff', 'person-badge-fill'],
  student: ['primary', 'Student', 'mortarboard-fill'],
  strike: ['warning', 'Strike', 'exclamation-triangle-fill'],
  ban: ['danger', 'Ban', 'slash-circle-fill'],
};

function badge(status) {
  const [c, label, icon] = BADGES[status] || ['secondary', String(status), 'circle'];
  return `<span class="badge text-bg-${c}"><i class="bi bi-${icon} me-1" aria-hidden="true"></i>${label}</span>`;
}

const NOTIF_ICONS = {
  success: 'check-circle-fill', danger: 'x-octagon-fill', warning: 'exclamation-triangle-fill', info: 'info-circle-fill',
};

module.exports = {
  badge,
  notifIcon: (t) => NOTIF_ICONS[t] || 'info-circle-fill',
  dt: (s) => (s ? D.dispDateTime(s) : '-'),
  date: (s) => (s ? D.dispDate(s) : '-'),
  time: (s) => (s ? D.dispTime(s) : '-'),
  range: (a, b) => `${D.dispDate(a)}, ${D.dispTime(a)} - ${D.dispTime(b)}`,
  hours: (a, b) => {
    const mins = Math.round((D.parseDT(b) - D.parseDT(a)) / 60000);
    return mins % 60 === 0 ? `${mins / 60} h` : `${(mins / 60).toFixed(1)} h`;
  },
};
