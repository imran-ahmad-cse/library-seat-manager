'use strict';
// Smaller modules: feedback, FAQ, lost & found, seat-change requests, visitor log, CSV export.
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const notifications = require('./notificationService');
const audit = require('./auditService');
const bookingService = require('./bookingService');

const text = (v, min, max, msg) => { const t = String(v || '').trim(); if (t.length < min || t.length > max) throw new AppError(msg); return t; };

/* feedback */
async function addFeedback(user, d) {
  const message = text(d.message, 5, 1000, 'Write your feedback (5-1000 characters).');
  const ftype = ['suggestion', 'praise', 'other'].includes(d.ftype) ? d.ftype : 'suggestion';
  await db.query('INSERT INTO feedback (user_id, ftype, message, created_at) VALUES (?,?,?,?)', [user.id, ftype, message, D.nowStr()]);
  await notifications.notifyStaff('info', 'New feedback', message.slice(0, 120), '/admin/feedback');
}

/* faq */
const faqList = () => db.query('SELECT * FROM faq ORDER BY sort_order, id');
async function faqSave(actor, d, ip) {
  const q = text(d.question, 5, 250, 'Write the question (5-250 characters).');
  const a = text(d.answer, 5, 4000, 'Write the answer.');
  const order = parseInt(d.sort_order, 10) || 0;
  if (d.id) await db.query('UPDATE faq SET question = ?, answer = ?, sort_order = ? WHERE id = ?', [q, a, order, parseInt(d.id, 10)]);
  else await db.query('INSERT INTO faq (question, answer, sort_order) VALUES (?,?,?)', [q, a, order]);
  await audit.log({ userId: actor.id, action: 'faq_saved', entity: 'faq', entityId: d.id ? parseInt(d.id, 10) : null, ip });
}
const faqDelete = async (actor, id, ip) => { await db.query('DELETE FROM faq WHERE id = ?', [id]); await audit.log({ userId: actor.id, action: 'faq_deleted', entity: 'faq', entityId: id, ip }); };

/* lost & found */
async function lfAdd(user, d) {
  if (!['lost', 'found'].includes(d.kind)) throw new AppError('Choose lost or found.');
  await db.query('INSERT INTO lost_found (user_id, kind, title, description, created_at) VALUES (?,?,?,?,?)',
    [user.id, d.kind, text(d.title, 3, 120, 'Give the item a short title.'), String(d.description || '').trim().slice(0, 500) || null, D.nowStr()]);
}
async function lfReturned(user, id) {
  const [r] = await db.query('SELECT user_id FROM lost_found WHERE id = ?', [id]);
  if (!r) throw new AppError('Item not found.', 404);
  if (r.user_id !== user.id && !['admin', 'staff'].includes(user.role)) throw new AppError('You cannot change this item.', 403);
  await db.query("UPDATE lost_found SET status = 'returned' WHERE id = ?", [id]);
}
const lfList = () => db.query('SELECT l.*, u.name FROM lost_found l JOIN users u ON u.id = l.user_id ORDER BY (l.status = \'open\') DESC, l.id DESC LIMIT 100');

/* seat change */
async function requestSeatChange(user, d) {
  const [b] = await db.query("SELECT id, seat_id, status, end_time FROM bookings WHERE id = ? AND user_id = ?", [parseInt(d.booking_id, 10) || 0, user.id]);
  if (!b || !['booked', 'checked_in'].includes(b.status) || b.end_time <= D.nowStr()) throw new AppError('Choose one of your current or upcoming bookings.');
  const [s] = await db.query("SELECT id, label FROM seats WHERE id = ? AND status = 'active'", [parseInt(d.to_seat_id, 10) || 0]);
  if (!s || s.id === b.seat_id) throw new AppError('Choose a different seat.');
  const reason = text(d.reason, 5, 255, 'Tell us why you want to move (5-255 characters).');
  const [dupe] = await db.query("SELECT id FROM seat_change_requests WHERE booking_id = ? AND status = 'pending'", [b.id]);
  if (dupe) throw new AppError('You already have a pending request for this booking.', 409);
  await db.query('INSERT INTO seat_change_requests (user_id, booking_id, to_seat_id, reason, created_at) VALUES (?,?,?,?,?)', [user.id, b.id, s.id, reason, D.nowStr()]);
  await notifications.notifyStaff('info', 'Seat change request', `${user.name} wants seat ${s.label}.`, '/admin/seat-changes');
}

async function reviewSeatChange(actor, id, approve, note, ip) {
  const [r] = await db.query('SELECT * FROM seat_change_requests WHERE id = ?', [id]);
  if (!r || r.status !== 'pending') throw new AppError('This request was already handled.', 409);
  if (approve) {
    await db.tx(async (conn) => {
      const [bk] = await db.run(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE', [r.booking_id]);
      if (!bk || !['booked', 'checked_in'].includes(bk.status)) throw new AppError('The booking is no longer active.', 409);
      const [seat] = await db.run(conn, 'SELECT * FROM seats WHERE id = ? FOR UPDATE', [r.to_seat_id]);
      if (!seat || seat.status !== 'active') throw new AppError('The requested seat is not available.', 409);
      const clash = await db.run(conn, "SELECT id FROM bookings WHERE seat_id = ? AND id <> ? AND status IN ('booked','checked_in') AND start_time < ? AND end_time > ? LIMIT 1", [seat.id, bk.id, bk.end_time, bk.start_time]);
      if (clash.length) throw new AppError('That seat is already booked for this time.', 409);
      await db.run(conn, 'UPDATE bookings SET seat_id = ?, updated_at = ? WHERE id = ?', [seat.id, D.nowStr(), bk.id]);
    });
    void bookingService;
  } else if (String(note || '').trim().length < 3) throw new AppError('Please give a reason when rejecting.');
  await db.query('UPDATE seat_change_requests SET status = ?, reviewed_by = ?, review_note = ? WHERE id = ?', [approve ? 'approved' : 'rejected', actor.id, String(note || '').slice(0, 255) || null, id]);
  await notifications.create(r.user_id, approve ? 'success' : 'warning', approve ? 'Seat change approved' : 'Seat change declined', approve ? 'Your booking was moved to the new seat.' : String(note || ''), '/my-bookings');
  await audit.log({ userId: actor.id, action: approve ? 'seat_change_approved' : 'seat_change_rejected', entity: 'seat_change', entityId: id, ip });
}

/* visitors */
async function visitorIn(actor, d) {
  await db.query('INSERT INTO visitors (name, phone, purpose, whom, in_time, created_by) VALUES (?,?,?,?,?,?)',
    [text(d.name, 2, 100, 'Enter the visitor name.'), String(d.phone || '').slice(0, 20) || null, text(d.purpose, 3, 150, 'Enter the purpose of the visit.'), String(d.whom || '').slice(0, 100) || null, D.nowStr(), actor.id]);
}

/* CSV export */
const EXPORTS = {
  attendance: { admin: false, headers: ['Date', 'Student', 'Email', 'Status', 'In', 'Out', 'Minutes', 'Source', 'Note'], range: true,
    sql: "SELECT a.att_date, u.name, u.email, a.status, a.in_time, a.out_time, a.minutes, a.source, a.note FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.att_date BETWEEN ? AND ? ORDER BY a.att_date, u.name" },
  dues: { admin: false, headers: ['Invoice', 'Student', 'Email', 'Due date', 'Status', 'Base', 'Discount', 'Late fee', 'Paid'], range: false,
    sql: "SELECT i.invoice_no, u.name, u.email, i.due_date, i.status, i.base_amount, i.discount_total, i.late_fee, i.paid_amount FROM fee_invoices i JOIN users u ON u.id = i.user_id WHERE i.status IN ('due','partial','overdue') ORDER BY i.due_date" },
  payments: { admin: true, headers: ['Receipt', 'Date', 'Student', 'Invoice', 'Method', 'Reference', 'Amount'], range: true,
    sql: "SELECT p.receipt_no, p.reviewed_at, u.name, i.invoice_no, p.method, p.utr, p.amount FROM fee_payments p JOIN users u ON u.id = p.user_id JOIN fee_invoices i ON i.id = p.invoice_id WHERE p.status = 'approved' AND DATE(p.reviewed_at) BETWEEN ? AND ? ORDER BY p.reviewed_at" },
  complaints: { admin: false, headers: ['ID', 'Created', 'Student', 'Category', 'Priority', 'Status', 'Title', 'Assigned to', 'Rating'], range: false,
    sql: "SELECT c.id, c.created_at, u.name, c.category, c.priority, c.status, c.title, a.name AS assignee, c.rating FROM complaints c JOIN users u ON u.id = c.user_id LEFT JOIN users a ON a.id = c.assigned_to WHERE c.is_deleted = 0 ORDER BY c.id DESC" },
  discounts: { admin: true, headers: ['Invoice', 'Student', 'Discount', 'Kind', 'Amount', 'Reason', 'Applied'], range: true,
    sql: "SELECT i.invoice_no, u.name, l.name AS dname, l.kind, l.amount, l.reason, l.created_at FROM invoice_discount_lines l JOIN fee_invoices i ON i.id = l.invoice_id JOIN users u ON u.id = i.user_id WHERE l.is_active = 1 AND DATE(l.created_at) BETWEEN ? AND ? ORDER BY l.created_at" },
  visitors: { admin: false, headers: ['Name', 'Phone', 'Purpose', 'Visiting', 'In', 'Out'], range: false,
    sql: 'SELECT name, phone, purpose, whom, in_time, out_time FROM visitors ORDER BY id DESC' },
};

function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // block spreadsheet formula injection
  return `"${s.replace(/"/g, '""')}"`;
}
async function exportCsv(type, from, to) {
  const def = EXPORTS[type];
  const rows = await db.query(def.sql, def.range ? [from, to] : []);
  const lines = [def.headers.map(csvCell).join(',')];
  rows.forEach((r) => lines.push(Object.values(r).map(csvCell).join(',')));
  return `\uFEFF${lines.join('\r\n')}`;
}

module.exports = { addFeedback, faqList, faqSave, faqDelete, lfAdd, lfReturned, lfList, requestSeatChange, reviewSeatChange, visitorIn, EXPORTS, exportCsv };
