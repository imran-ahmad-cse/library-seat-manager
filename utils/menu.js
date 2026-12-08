'use strict';
// ONE menu definition powers the desktop sidebar, the mobile bottom bar and the "More" sheet.
// roles: who sees the item; bar: roles for which it sits in the scrollable bottom bar (others go to "More").
const S = 'student'; const F = 'staff'; const A = 'admin'; const M = 'mentor';
const ITEMS = [
  // student
  { key: 'home', label: 'Home', icon: 'house-door-fill', href: '/dashboard', roles: [S], bar: [S], exact: true },
  { key: 'book', label: 'Book Seat', icon: 'grid-3x3-gap-fill', href: '/seats', roles: [S], bar: [S] },
  { key: 'bookings', label: 'My Bookings', icon: 'calendar-check-fill', href: '/my-bookings', roles: [S], bar: [S] },
  { key: 'attendance', label: 'Attendance', icon: 'clipboard2-check-fill', href: '/attendance', roles: [S], bar: [S] },
  { key: 'fees', label: 'Fees', icon: 'wallet2', href: '/fees', roles: [S], bar: [S], badge: 'fees_due' },
  { key: 'doubts', label: 'Doubts', icon: 'question-circle-fill', href: '/doubts', roles: [S, M], bar: [S, M] },
  { key: 'chat', label: 'Chat', icon: 'chat-dots-fill', href: '/chat', roles: [S, F, A, M], bar: [S, F, A, M], badge: 'chat' },
  { key: 'notices', label: 'Notices', icon: 'megaphone-fill', href: '/notices', roles: [S, M], bar: [S, M], badge: 'notices' },
  { key: 'complaints', label: 'Complaints', icon: 'exclamation-octagon-fill', href: '/complaints', roles: [S], bar: [S] },
  { key: 'feedback', label: 'Feedback', icon: 'lightbulb-fill', href: '/feedback', roles: [S], bar: [] },
  { key: 'seatchange', label: 'Seat Change', icon: 'arrow-left-right', href: '/seat-change', roles: [S], bar: [] },
  { key: 'lostfound', label: 'Lost & Found', icon: 'search-heart-fill', href: '/lost-found', roles: [S, F, A], bar: [] },
  { key: 'faq', label: 'Rules & FAQ', icon: 'journal-text', href: '/faq', roles: [S, F, A, M], bar: [] },
  // staff + admin
  { key: 'dash', label: 'Dashboard', icon: 'speedometer2', href: '/admin', roles: [F, A], bar: [F, A], exact: true },
  { key: 'abookings', label: 'Bookings', icon: 'calendar-check-fill', href: '/admin/bookings', roles: [F, A], bar: [F, A] },
  { key: 'occupancy', label: 'Occupancy', icon: 'people-fill', href: '/admin/occupancy', roles: [F, A], bar: [F, A] },
  { key: 'aattendance', label: 'Attendance', icon: 'clipboard2-check-fill', href: '/admin/attendance', roles: [F, A], bar: [F, A], badge: 'leaves' },
  { key: 'afees', label: 'Fees', icon: 'wallet2', href: '/admin/fees', roles: [F, A], bar: [F, A], badge: 'payments' },
  { key: 'acomplaints', label: 'Complaints', icon: 'exclamation-octagon-fill', href: '/admin/complaints', roles: [F, A], bar: [F, A], badge: 'complaints' },
  { key: 'anotices', label: 'Notices', icon: 'megaphone-fill', href: '/admin/notices', roles: [F, A], bar: [F, A] },
  { key: 'visitors', label: 'Visitors', icon: 'door-open-fill', href: '/admin/visitors', roles: [F, A], bar: [] },
  { key: 'seatchanges', label: 'Seat Requests', icon: 'arrow-left-right', href: '/admin/seat-changes', roles: [F, A], bar: [], badge: 'seatchanges' },
  { key: 'afeedback', label: 'Feedback', icon: 'lightbulb-fill', href: '/admin/feedback', roles: [F, A], bar: [] },
  // admin only
  { key: 'layout', label: 'Layout', icon: 'diagram-3-fill', href: '/admin/layout', roles: [A], bar: [] },
  { key: 'users', label: 'Users', icon: 'person-gear', href: '/admin/users', roles: [A], bar: [] },
  { key: 'discounts', label: 'Discounts', icon: 'tags-fill', href: '/admin/discounts', roles: [A], bar: [], badge: 'discounts' },
  { key: 'penalties', label: 'Penalties', icon: 'slash-circle-fill', href: '/admin/penalties', roles: [A], bar: [] },
  { key: 'reports', label: 'Reports', icon: 'bar-chart-line-fill', href: '/admin/reports', roles: [A], bar: [] },
  { key: 'settings', label: 'Settings', icon: 'gear-fill', href: '/admin/settings', roles: [A], bar: [] },
  { key: 'audit', label: 'Audit log', icon: 'shield-check', href: '/admin/audit', roles: [A], bar: [] },
  // mentor
  { key: 'moderation', label: 'Moderation', icon: 'shield-exclamation', href: '/chat/moderation', roles: [A, M], bar: [M] },
  { key: 'profile', label: 'Profile', icon: 'person-circle', href: '/profile', roles: [S, F, A, M], bar: [S, M], },
];

function menuFor(role) {
  const mine = ITEMS.filter((i) => i.roles.includes(role));
  return { bar: mine.filter((i) => i.bar.includes(role)), more: mine.filter((i) => !i.bar.includes(role)), all: mine };
}

/** Where to send a user straight after login. */
const homeFor = (role) => ({ student: '/dashboard', mentor: '/doubts' }[role] || '/admin');

module.exports = { menuFor, homeFor };
