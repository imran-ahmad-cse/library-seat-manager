'use strict';
// Small counters shown on menu items (unread notices/chat, pending work for staff...).
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const noticeSql = require('./noticeSql');

const n = async (sql, p = []) => { const [r] = await db.query(sql, p); return Number(r.n) || 0; };

async function counts(u) {
  const b = {};
  const now = D.nowStr();
  b.chat = await n(
    `SELECT COUNT(*) AS n FROM chat_messages m JOIN chat_members cm ON cm.room_id = m.room_id AND cm.user_id = ?
      WHERE m.id > cm.last_read_id AND m.user_id <> ? AND m.deleted = 0`, [u.id, u.id]);
  if (['student', 'mentor'].includes(u.role)) {
    b.notices = await n(
      `SELECT COUNT(*) AS n FROM notices n WHERE ${noticeSql.visible('n')} AND NOT EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id AND r.user_id = ?)`,
      [...noticeSql.visibleParams(u, now), u.id]);
  }
  if (u.role === 'student') {
    b.fees_due = await n("SELECT COUNT(*) AS n FROM fee_invoices WHERE user_id = ? AND status IN ('overdue')", [u.id]);
  }
  if (['staff', 'admin'].includes(u.role)) {
    b.payments = await n("SELECT COUNT(*) AS n FROM fee_payments WHERE status = 'pending'");
    b.leaves = await n("SELECT COUNT(*) AS n FROM leave_requests WHERE status = 'pending'");
    b.complaints = await n("SELECT COUNT(*) AS n FROM complaints WHERE is_deleted = 0 AND status IN ('open','reopened')");
    b.seatchanges = await n("SELECT COUNT(*) AS n FROM seat_change_requests WHERE status = 'pending'");
  }
  if (u.role === 'admin') b.discounts = await n("SELECT COUNT(*) AS n FROM fee_discounts WHERE approval = 'pending'");
  return b;
}

module.exports = { counts };
