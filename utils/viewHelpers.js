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
  present: ['success', 'Present', 'check-circle-fill'], late: ['warning', 'Late', 'clock-fill'], absent: ['danger', 'Absent', 'x-circle-fill'], leave: ['info', 'Leave', 'calendar2-minus-fill'],
  due: ['info', 'Due', 'hourglass-split'], paid: ['success', 'Paid', 'check-circle-fill'], partial: ['warning', 'Partly paid', 'pie-chart-fill'], overdue: ['danger', 'Overdue', 'exclamation-octagon-fill'], waived: ['secondary', 'Waived', 'slash-circle'],
  approved: ['success', 'Approved', 'check-circle-fill'], rejected: ['danger', 'Rejected', 'x-circle-fill'], paused: ['warning', 'Paused', 'pause-circle-fill'], expired: ['secondary', 'Expired', 'clock-history'],
  open: ['danger', 'Open', 'exclamation-circle-fill'], assigned: ['info', 'Assigned', 'person-check-fill'], in_progress: ['warning', 'In progress', 'gear-fill'], resolved: ['success', 'Resolved', 'check-circle-fill'], closed: ['secondary', 'Closed', 'lock-fill'], reopened: ['danger', 'Reopened', 'arrow-counterclockwise'],
  urgent: ['danger', 'Urgent', 'megaphone-fill'], important: ['warning', 'Important', 'exclamation-triangle-fill'], general: ['info', 'General', 'info-circle-fill'], holiday: ['secondary', 'Holiday', 'calendar-x-fill'], exam: ['primary', 'Exam', 'journal-check'], event: ['success', 'Event', 'stars'], fee: ['warning', 'Fees', 'wallet2'],
  high: ['warning', 'High', 'arrow-up-circle-fill'], normal: ['info', 'Normal', 'dash-circle-fill'], low: ['secondary', 'Low', 'arrow-down-circle-fill'],
  verified: ['success', 'Verified', 'patch-check-fill'], solved: ['success', 'Solved', 'check-circle-fill'], returned: ['success', 'Returned', 'check-circle-fill'], lost: ['danger', 'Lost', 'search'], found: ['success', 'Found', 'search-heart-fill'], mentor: ['info', 'Mentor', 'patch-check-fill'],
};

function badge(status) {
  const [c, label, icon] = BADGES[status] || ['secondary', String(status), 'circle'];
  return `<span class="badge text-bg-${c}"><i class="bi bi-${icon} me-1" aria-hidden="true"></i>${label}</span>`;
}

const NOTIF_ICONS = {
  success: 'check-circle-fill', danger: 'x-octagon-fill', warning: 'exclamation-triangle-fill', info: 'info-circle-fill',
};

const money = (v) => `INR ${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nl = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer nofollow">$1</a>').replace(/\n/g, '<br>');

module.exports = {
  money,
  nl, // escape HTML, auto-link URLs, keep line breaks (safe for <%- %>)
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
