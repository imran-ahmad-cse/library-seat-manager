'use strict';
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const discounts = require('./discountService');
const notifications = require('./notificationService');
const audit = require('./auditService');

const { toP, fromP } = discounts;
const MONTHS = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12, one_time: 0 };
const UTR_RE = /^[A-Za-z0-9]{12,22}$/;

function addMonths(dateStr, n) {
  const d = D.parseDT(dateStr);
  const day = d.getDate();
  d.setDate(1); d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return D.fmtDate(d);
}

/** Adds the numbers the screens need: effective late fee, total, amount still due. */
function decorate(inv, S) {
  const baseP = toP(inv.base_amount); const lateP = toP(inv.late_fee); const discP = toP(inv.discount_total);
  const lateRed = S.discount_on_late_fee && baseP ? Math.round((lateP * discP) / baseP) : 0;
  const lateEffP = Math.max(lateP - lateRed, 0);
  const totalP = Math.max(toP(inv.net_amount) + lateEffP - toP(inv.adjust_total), 0);
  const dueP = Math.max(totalP - toP(inv.paid_amount), 0);
  return { ...inv, late_eff: fromP(lateEffP), total: fromP(totalP), due: fromP(dueP), dueP, totalP };
}

function statusFor(inv, S) {
  const d = decorate(inv, S);
  const paidP = toP(inv.paid_amount);
  if (inv.status === 'cancelled') return 'cancelled';
  if (d.totalP === 0 && paidP === 0) return toP(inv.adjust_total) > 0 ? 'waived' : (inv.status === 'waived' ? 'waived' : 'paid');
  if (d.dueP === 0) return 'paid';
  if (inv.due_date < D.todayStr()) return 'overdue';
  return paidP > 0 ? 'partial' : 'due';
}

async function reload(conn, id) {
  const [inv] = await db.run(conn, 'SELECT * FROM fee_invoices WHERE id = ?', [id]);
  return inv;
}
async function refreshStatus(conn, id, S) {
  const inv = await reload(conn, id);
  const st = statusFor(inv, S);
  if (st !== inv.status) await db.run(conn, 'UPDATE fee_invoices SET status = ? WHERE id = ?', [st, id]);
  return { ...inv, status: st };
}

/* ---------------- plans ---------------- */
async function createPlan(d, actor, ip) {
  const name = String(d.name || '').trim();
  if (name.length < 2 || name.length > 80) throw new AppError('Plan name must be 2-80 characters.');
  const amount = Number(d.amount);
  if (!(amount > 0)) throw new AppError('Enter the plan amount.');
  if (!(d.cycle in MONTHS)) throw new AppError('Choose a billing cycle.');
  const money = (v) => Math.max(Number(v) || 0, 0).toFixed(2);
  try {
    const r = await db.query(
      `INSERT INTO fee_plans (name, amount, cycle, shift_label, registration_fee, deposit, late_fee_type, late_fee_amount, late_grace_days, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [name, amount.toFixed(2), d.cycle, String(d.shift_label || '').slice(0, 40) || null, money(d.registration_fee), money(d.deposit), d.late_fee_type === 'per_day' ? 'per_day' : 'flat', money(d.late_fee_amount), Math.max(parseInt(d.late_grace_days, 10) || 0, 0), D.nowStr()]);
    await audit.log({ userId: actor.id, action: 'fee_plan_created', entity: 'fee_plan', entityId: r.insertId, details: name, ip });
    return r.insertId;
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw new AppError('A plan with that name already exists.', 409); throw e; }
}

/* ---------------- invoices ---------------- */
/** Creates one invoice for a student plan inside a transaction (plan/seasonal/advance/student discounts are applied here). */
async function generateInvoice(conn, sfp, S) {
  const [plan] = await db.run(conn, 'SELECT * FROM fee_plans WHERE id = ?', [sfp.plan_id]);
  const cycles = Math.max(sfp.cycles, 1);
  const baseP = toP(plan.amount) * cycles;
  const extraP = sfp.first_billed ? 0 : toP(plan.registration_fee) + toP(plan.deposit);
  const due = sfp.next_due_date;
  const cands = await discounts.creationCandidates(conn, { userId: sfp.user_id, planId: plan.id, cycles, asOf: D.todayStr() });
  const result = discounts.combine(cands, baseP, S);
  const label = `${plan.name}${cycles > 1 ? ` (${cycles} cycles)` : ''} - due ${D.dispDate(due)}`;
  const ins = await db.run(conn,
    `INSERT INTO fee_invoices (user_id, plan_id, sfp_id, period_label, cycles, due_date, base_amount, extra_amount, discount_total, net_amount, status, created_at)
     VALUES (?,?,?,?,?,?,?,?,0,?, 'due', ?)`,
    [sfp.user_id, plan.id, sfp.id, label.slice(0, 60), cycles, due, fromP(baseP), fromP(extraP), fromP(baseP + extraP), D.nowStr()]);
  const id = ins.insertId;
  await db.run(conn, 'UPDATE fee_invoices SET invoice_no = ? WHERE id = ?', [`INV-${due.slice(0, 4)}${due.slice(5, 7)}-${String(id).padStart(5, '0')}`, id]);
  await discounts.saveLines(conn, id, baseP, extraP, result, null);
  for (const l of result.lines) {
    if (l.sd_id && l.once) await db.run(conn, "UPDATE student_discounts SET status = 'used' WHERE id = ?", [l.sd_id]);
  }
  const m = MONTHS[plan.cycle] * cycles;
  if (m === 0) await db.run(conn, 'UPDATE student_fee_plans SET is_active = 0, first_billed = 1 WHERE id = ?', [sfp.id]);
  else await db.run(conn, 'UPDATE student_fee_plans SET next_due_date = ?, first_billed = 1 WHERE id = ?', [addMonths(due, m), sfp.id]);
  return id;
}

async function assignPlan(d, actor, ip) {
  const [u] = await db.query("SELECT id, name FROM users WHERE role = 'student' AND (id = ? OR email = ? OR member_no = ?) LIMIT 1", [parseInt(d.user, 10) || 0, String(d.user || '').toLowerCase(), String(d.user || '')]);
  if (!u) throw new AppError('Student not found. Use the email or member number.', 404);
  const [plan] = await db.query('SELECT * FROM fee_plans WHERE id = ? AND is_active = 1', [parseInt(d.plan_id, 10) || 0]);
  if (!plan) throw new AppError('Choose an active fee plan.');
  if (!D.isValidDate(d.start_date)) throw new AppError('Choose the first due date.');
  const cycles = Math.min(Math.max(parseInt(d.cycles, 10) || 1, 1), 24);
  if (cycles > 1 && plan.cycle === 'one_time') throw new AppError('One-time plans cannot be prepaid for several cycles.');
  const S = await settingsService.getSettings();
  const invoiceId = await db.tx(async (conn) => {
    await db.run(conn, 'UPDATE student_fee_plans SET is_active = 0 WHERE user_id = ? AND is_active = 1', [u.id]);
    const r = await db.run(conn, 'INSERT INTO student_fee_plans (user_id, plan_id, start_date, next_due_date, cycles, notes, created_at) VALUES (?,?,?,?,?,?,?)',
      [u.id, plan.id, d.start_date, d.start_date, cycles, String(d.notes || '').slice(0, 255) || null, D.nowStr()]);
    const [sfp] = await db.run(conn, 'SELECT * FROM student_fee_plans WHERE id = ?', [r.insertId]);
    return generateInvoice(conn, sfp, S);
  });
  await notifications.create(u.id, 'info', 'Fee plan assigned', `${plan.name} was assigned to you${cycles > 1 ? ` for ${cycles} cycles` : ''}. See the Fees page.`, '/fees');
  await audit.log({ userId: actor.id, action: 'fee_plan_assigned', entity: 'user', entityId: u.id, details: `${plan.name} x${cycles}`, ip });
  return { invoiceId, student: u.name };
}

/** Daily: bill every plan whose next due date is within the lead time. */
async function runInvoiceGeneration() {
  const S = await settingsService.getSettings();
  const horizon = D.fmtDate(D.addMinutes(new Date(), S.invoice_lead_days * 24 * 60));
  let made = 0;
  for (let round = 0; round < 12; round += 1) {
    const due = await db.query('SELECT * FROM student_fee_plans WHERE is_active = 1 AND next_due_date <= ?', [horizon]);
    if (!due.length) break;
    for (const sfp of due) {
      try {
        const id = await db.tx((conn) => generateInvoice(conn, sfp, S));
        made += 1;
        await notifications.create(sfp.user_id, 'info', 'New fee invoice', 'A new fee invoice is ready on your Fees page.', '/fees');
        void id;
      } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') await db.query('UPDATE student_fee_plans SET next_due_date = DATE_ADD(next_due_date, INTERVAL 1 MONTH) WHERE id = ?', [sfp.id]);
        else console.error('[fees] invoice generation failed:', e.message);
      }
    }
  }
  return made;
}

/** Daily: update overdue status and late fees. */
async function refreshOverdue() {
  const S = await settingsService.getSettings();
  const today = D.todayStr();
  const rows = await db.query(
    `SELECT i.*, p.late_fee_type, p.late_fee_amount, p.late_grace_days FROM fee_invoices i LEFT JOIN fee_plans p ON p.id = i.plan_id WHERE i.status IN ('due','partial','overdue')`);
  for (const r of rows) {
    let late = 0;
    if (r.due_date < today && r.late_fee_amount !== null) {
      const daysLate = Math.floor((D.parseDT(today) - D.parseDT(r.due_date)) / 864e5) - r.late_grace_days;
      if (daysLate > 0) late = r.late_fee_type === 'per_day' ? toP(r.late_fee_amount) * daysLate : toP(r.late_fee_amount);
    }
    await db.query('UPDATE fee_invoices SET late_fee = ? WHERE id = ?', [fromP(late), r.id]);
    await refreshStatus(null, r.id, S);
  }
}

/** Daily in-app reminders: before due, on due date, every 3 days when overdue, and when an early-payment deadline is close. */
async function sendReminders() {
  const S = await settingsService.getSettings();
  const today = D.todayStr();
  const soon = D.fmtDate(D.addMinutes(new Date(), S.reminder_days * 24 * 60));
  let n = 0;
  const rows = await db.query("SELECT * FROM fee_invoices WHERE status IN ('due','partial','overdue')");
  for (const r of rows) {
    const d = decorate(r, S);
    if (d.dueP <= 0) continue;
    const daysLate = Math.floor((D.parseDT(today) - D.parseDT(r.due_date)) / 864e5);
    let msg = null; let type = 'warning';
    if (r.due_date === soon) msg = `Fees of INR ${d.due} are due on ${D.dispDate(r.due_date)}.`;
    else if (r.due_date === today) msg = `Fees of INR ${d.due} are due today.`;
    else if (daysLate > 0 && daysLate % 3 === 0) { msg = `Fees of INR ${d.due} are overdue by ${daysLate} days.`; type = 'danger'; }
    else {
      const early = await discounts.earlyCandidates(null, { planId: r.plan_id, dueDate: r.due_date, asOf: today });
      const tomorrow = D.fmtDate(D.addMinutes(new Date(), 24 * 60));
      const hit = early.find((e) => e.deadline === tomorrow || e.deadline === today);
      if (hit) { msg = `Pay by ${D.dispDate(hit.deadline)} to get "${hit.name}" on your fees.`; type = 'info'; }
    }
    if (msg) { await notifications.create(r.user_id, type, 'Fee reminder', msg, `/fees/pay/${r.id}`); n += 1; }
  }
  return n;
}

/* ---------------- payments ---------------- */
async function lockInvoice(conn, id) {
  const [inv] = await db.run(conn, 'SELECT * FROM fee_invoices WHERE id = ? FOR UPDATE', [id]);
  if (!inv) throw new AppError('Invoice not found.', 404);
  return inv;
}

async function submitStudentPayment({ user, invoiceId, amount, utr, screenshot, coupon }) {
  if (!screenshot) throw new AppError('Please upload the payment screenshot.');
  const cleanUtr = String(utr || '').trim().toUpperCase();
  if (!UTR_RE.test(cleanUtr)) throw new AppError('Enter the UTR / transaction ID (12-22 letters or numbers).');
  const [dupe] = await db.query('SELECT id FROM fee_payments WHERE utr = ?', [cleanUtr]);
  if (dupe) throw new AppError('This UTR was already used for another payment. Please check the number.', 409);
  const S = await settingsService.getSettings();
  try {
    return await db.tx(async (conn) => {
      const inv = await lockInvoice(conn, invoiceId);
      if (inv.user_id !== user.id) throw new AppError('Invoice not found.', 404);
      if (['paid', 'cancelled', 'waived'].includes(inv.status)) throw new AppError('This invoice does not need a payment.', 409);
      const [pending] = await db.run(conn, "SELECT id FROM fee_payments WHERE invoice_id = ? AND status = 'pending' LIMIT 1", [inv.id]);
      if (pending) throw new AppError('You already have a payment waiting for verification on this invoice.', 409);
      const pv = await discounts.preview(conn, inv, { coupon, asOf: D.todayStr(), S });
      const amtP = toP(amount);
      if (!(amtP > 0) || amtP > pv.payableP) throw new AppError(`Enter an amount between 0.01 and ${pv.payable}.`);
      const r = await db.run(conn,
        `INSERT INTO fee_payments (invoice_id, user_id, amount, expected_amount, method, utr, screenshot, coupon_code, status, created_by, created_at)
         VALUES (?,?,?,?, 'upi', ?,?,?, 'pending', ?, ?)`,
        [inv.id, user.id, fromP(amtP), pv.payable, cleanUtr, screenshot, coupon ? String(coupon).trim().toUpperCase() : null, user.id, D.nowStr()]);
      await audit.log({ userId: user.id, action: 'payment_submitted', entity: 'payment', entityId: r.insertId, details: `UTR ${cleanUtr} INR ${fromP(amtP)}` });
      await notifications.notifyStaff('info', 'Payment to verify', `${user.name} submitted INR ${fromP(amtP)} (UTR ${cleanUtr}).`, `/admin/fees/payments/${r.insertId}`);
      return r.insertId;
    });
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new AppError('This UTR was already used for another payment.', 409);
    throw e;
  }
}

/** Inside a transaction: lock discounts, add the money to the invoice, create the receipt. */
async function approveInTx(conn, paymentId, actor, amountOverride, S) {
  const [pay] = await db.run(conn, 'SELECT * FROM fee_payments WHERE id = ? FOR UPDATE', [paymentId]);
  if (!pay) throw new AppError('Payment not found.', 404);
  if (pay.status !== 'pending') throw new AppError('This payment was already reviewed.', 409);
  const inv = await lockInvoice(conn, pay.invoice_id);
  if (['cancelled', 'paid'].includes(inv.status)) throw new AppError('This invoice is already closed.', 409);
  const couponId = await discounts.finalize(conn, inv, { coupon: pay.coupon_code, asOf: pay.created_at.slice(0, 10), actorId: actor.id, S });
  const fresh = decorate(await reload(conn, inv.id), S);
  const wantP = toP(amountOverride !== undefined && amountOverride !== '' ? amountOverride : pay.amount);
  const applyP = Math.min(wantP, fresh.dueP);
  if (!(applyP > 0)) throw new AppError('Nothing is due on this invoice.', 409);
  const ym = D.todayStr().slice(0, 7).replace('-', '');
  await db.run(conn, "UPDATE fee_payments SET status = 'approved', amount = ?, receipt_no = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?",
    [fromP(applyP), `RCPT-${ym}-${String(pay.id).padStart(5, '0')}`, actor.id, D.nowStr(), pay.id]);
  await db.run(conn, 'UPDATE fee_invoices SET paid_amount = paid_amount + ? WHERE id = ?', [fromP(applyP), inv.id]);
  if (couponId) {
    await db.run(conn, 'INSERT INTO fee_coupon_uses (discount_id, user_id, invoice_id, created_at) VALUES (?,?,?,?)', [couponId, inv.user_id, inv.id, D.nowStr()]);
    await db.run(conn, 'UPDATE fee_discounts SET used_count = used_count + 1 WHERE id = ?', [couponId]);
  }
  const done = await refreshStatus(conn, inv.id, S);
  return { pay, inv: done, appliedP: applyP, capped: applyP < wantP };
}

async function approve(paymentId, actor, amountOverride, ip) {
  const S = await settingsService.getSettings();
  const r = await db.tx((conn) => approveInTx(conn, paymentId, actor, amountOverride, S));
  await notifications.create(r.pay.user_id, 'success', 'Payment approved', `INR ${fromP(r.appliedP)} received for ${r.inv.invoice_no}. Your receipt is ready.`, '/fees');
  await audit.log({ userId: actor.id, action: 'payment_approved', entity: 'payment', entityId: paymentId, details: `INR ${fromP(r.appliedP)}${r.capped ? ' (capped to amount due)' : ''}`, ip });
  return r;
}

async function reject(paymentId, reason, actor, ip) {
  const why = String(reason || '').trim();
  if (why.length < 3) throw new AppError('Please give a reason for rejecting.');
  const res = await db.query("UPDATE fee_payments SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND status = 'pending'", [why.slice(0, 255), actor.id, D.nowStr(), paymentId]);
  if (!res.affectedRows) throw new AppError('This payment was already reviewed.', 409);
  const [p] = await db.query('SELECT user_id, invoice_id FROM fee_payments WHERE id = ?', [paymentId]);
  await notifications.create(p.user_id, 'danger', 'Payment rejected', `Your payment was not accepted: ${why}. You can submit it again.`, `/fees/pay/${p.invoice_id}`);
  await audit.log({ userId: actor.id, action: 'payment_rejected', entity: 'payment', entityId: paymentId, details: why, ip });
}

/** Staff records cash / bank / cheque / counter UPI. Approved immediately. */
async function recordPayment({ invoiceId, amount, method, reference, coupon, actor, ip }) {
  if (!['cash', 'upi', 'bank', 'cheque'].includes(method)) throw new AppError('Choose a payment method.');
  const amtP = toP(amount);
  if (!(amtP > 0)) throw new AppError('Enter the amount received.');
  const ref = String(reference || '').trim().toUpperCase() || null;
  if (ref && !/^[A-Z0-9\-]{4,30}$/.test(ref)) throw new AppError('Reference may contain letters, numbers and dashes only.');
  const S = await settingsService.getSettings();
  try {
    const r = await db.tx(async (conn) => {
      const inv = await lockInvoice(conn, invoiceId);
      if (['cancelled', 'paid'].includes(inv.status)) throw new AppError('This invoice is already closed.', 409);
      const ins = await db.run(conn,
        `INSERT INTO fee_payments (invoice_id, user_id, amount, expected_amount, method, utr, coupon_code, status, created_by, created_at) VALUES (?,?,?,?,?,?,?, 'pending', ?, ?)`,
        [inv.id, inv.user_id, fromP(amtP), fromP(amtP), method, ref, coupon ? String(coupon).trim().toUpperCase() : null, actor.id, D.nowStr()]);
      return { ...(await approveInTx(conn, ins.insertId, actor, undefined, S)), paymentId: ins.insertId };
    });
    await notifications.create(r.pay.user_id, 'success', 'Payment recorded', `INR ${fromP(r.appliedP)} received (${method}). Receipt ready.`, '/fees');
    await audit.log({ userId: actor.id, action: 'payment_recorded', entity: 'payment', entityId: r.paymentId, details: `${method} INR ${fromP(r.appliedP)}`, ip });
    return r;
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new AppError('That reference number was already used.', 409);
    throw e;
  }
}

async function adjust({ invoiceId, type, amount, reason, actor, ip }) {
  const S = await settingsService.getSettings();
  const why = String(reason || '').trim();
  if (why.length < 5) throw new AppError('A reason is required (at least 5 characters).');
  const aP = toP(amount);
  if (!(aP > 0)) throw new AppError('Enter an amount above 0.');
  if (!['waiver', 'refund'].includes(type)) throw new AppError('Choose waiver or refund.');
  await db.tx(async (conn) => {
    const inv = decorate(await lockInvoice(conn, invoiceId), S);
    if (type === 'waiver') {
      if (aP > inv.dueP) throw new AppError(`A waiver cannot be more than the amount due (INR ${inv.due}).`);
      await db.run(conn, 'UPDATE fee_invoices SET adjust_total = adjust_total + ? WHERE id = ?', [fromP(aP), inv.id]);
    } else {
      if (aP > toP(inv.paid_amount)) throw new AppError('A refund cannot be more than the amount paid.');
      await db.run(conn, 'UPDATE fee_invoices SET paid_amount = paid_amount - ? WHERE id = ?', [fromP(aP), inv.id]);
    }
    await db.run(conn, 'INSERT INTO fee_adjustments (invoice_id, type, amount, reason, created_by, created_at) VALUES (?,?,?,?,?,?)', [inv.id, type, fromP(aP), why.slice(0, 255), actor.id, D.nowStr()]);
    await refreshStatus(conn, inv.id, S);
  });
  await audit.log({ userId: actor.id, action: `fee_${type}`, entity: 'invoice', entityId: invoiceId, details: `INR ${fromP(aP)}: ${why}`, ip });
}

/* ---------------- reading ---------------- */
async function invoicesFor(userId, S) {
  const rows = await db.query(
    `SELECT i.*, (SELECT COUNT(*) FROM fee_payments p WHERE p.invoice_id = i.id AND p.status = 'pending') AS pending_pay FROM fee_invoices i WHERE i.user_id = ? ORDER BY i.due_date DESC, i.id DESC LIMIT 100`, [userId]);
  return rows.map((r) => decorate(r, S));
}

async function invoiceDetail(id, S) {
  const [inv] = await db.query(
    `SELECT i.*, u.name AS student, u.email, u.member_no, p.name AS plan_name FROM fee_invoices i JOIN users u ON u.id = i.user_id LEFT JOIN fee_plans p ON p.id = i.plan_id WHERE i.id = ?`, [id]);
  if (!inv) return null;
  const [lines, pays, adj] = await Promise.all([
    db.query('SELECT * FROM invoice_discount_lines WHERE invoice_id = ? ORDER BY id', [id]),
    db.query('SELECT p.*, r.name AS reviewer FROM fee_payments p LEFT JOIN users r ON r.id = p.reviewed_by WHERE p.invoice_id = ? ORDER BY p.id DESC', [id]),
    db.query('SELECT a.*, u.name AS by_name FROM fee_adjustments a LEFT JOIN users u ON u.id = a.created_by WHERE a.invoice_id = ? ORDER BY a.id DESC', [id]),
  ]);
  return { inv: decorate(inv, S), lines, pays, adj };
}

async function dues({ q = '', status = '' } = {}, S) {
  const where = ["i.status IN ('due','partial','overdue')"]; const p = [];
  if (status && ['due', 'partial', 'overdue'].includes(status)) { where.push('i.status = ?'); p.push(status); }
  if (q) { where.push('(u.name LIKE ? OR u.email LIKE ? OR u.member_no LIKE ? OR i.invoice_no LIKE ?)'); p.push(...Array(4).fill(`%${q}%`)); }
  const rows = await db.query(`SELECT i.*, u.name AS student, u.email FROM fee_invoices i JOIN users u ON u.id = i.user_id WHERE ${where.join(' AND ')} ORDER BY (i.status = 'overdue') DESC, i.due_date LIMIT 200`, p);
  return rows.map((r) => decorate(r, S));
}

async function report(from, to) {
  const pays = await db.query(
    `SELECT p.*, pl.name AS plan_name FROM fee_payments p JOIN fee_invoices i ON i.id = p.invoice_id LEFT JOIN fee_plans pl ON pl.id = i.plan_id
      WHERE p.status = 'approved' AND DATE(p.reviewed_at) BETWEEN ? AND ?`, [from, to]);
  const sum = (arr, key) => { const m = {}; arr.forEach((x) => { const k = key(x); m[k] = (m[k] || 0) + toP(x.amount); }); return Object.entries(m).map(([k, v]) => ({ k, amount: fromP(v) })).sort((a, b) => a.k.localeCompare(b.k)); };
  const lines = await db.query(
    `SELECT l.*, u.name AS giver, i.plan_id, pl.name AS plan_name, i.user_id FROM invoice_discount_lines l JOIN fee_invoices i ON i.id = l.invoice_id
       LEFT JOIN users u ON u.id = l.applied_by LEFT JOIN fee_plans pl ON pl.id = i.plan_id WHERE l.is_active = 1 AND DATE(l.created_at) BETWEEN ? AND ?`, [from, to]);
  const [billed] = await db.query('SELECT COALESCE(SUM(base_amount),0) AS b FROM fee_invoices WHERE due_date BETWEEN ? AND ? AND status <> ?', [from, to, 'cancelled']);
  const dTotalP = lines.reduce((a, l) => a + toP(l.amount), 0);
  const grp = (key) => { const m = {}; lines.forEach((l) => { const k = key(l) || '-'; m[k] = m[k] || { count: 0, p: 0 }; m[k].count += 1; m[k].p += toP(l.amount); }); return Object.entries(m).map(([k, v]) => ({ k, count: v.count, amount: fromP(v.p) })).sort((a, b) => Number(b.amount) - Number(a.amount)); };
  const coupons = await db.query('SELECT d.code, d.name, COUNT(c.id) AS uses FROM fee_coupon_uses c JOIN fee_discounts d ON d.id = c.discount_id WHERE DATE(c.created_at) BETWEEN ? AND ? GROUP BY d.id ORDER BY uses DESC', [from, to]);
  return {
    from, to, collected: fromP(pays.reduce((a, p) => a + toP(p.amount), 0)), count: pays.length,
    byDay: sum(pays, (p) => p.reviewed_at.slice(0, 10)), byMethod: sum(pays, (p) => p.method), byPlan: sum(pays, (p) => p.plan_name || '-'),
    discount: {
      total: fromP(dTotalP), lines: lines.length, students: new Set(lines.map((l) => l.user_id)).size,
      pctOfBilled: Number(billed.b) ? Math.round((dTotalP / toP(billed.b)) * 1000) / 10 : 0,
      byKind: grp((l) => l.kind), byReason: grp((l) => l.reason || l.name), byPlan: grp((l) => l.plan_name), byMonth: grp((l) => l.created_at.slice(0, 7)), byGiver: grp((l) => l.giver || 'Automatic'), coupons,
    },
  };
}

async function dueSummary(userId, S) {
  const inv = (await invoicesFor(userId, S)).filter((i) => ['due', 'partial', 'overdue'].includes(i.status));
  const totalP = inv.reduce((a, i) => a + i.dueP, 0);
  let saving = null;
  const next = inv.filter((i) => i.dueP > 0).sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
  if (next) {
    const early = await discounts.earlyCandidates(null, { planId: next.plan_id, dueDate: next.due_date, asOf: D.todayStr() });
    if (early.length) {
      const pv = await discounts.preview(null, next, { S });
      if (pv.extraSavingP > 0) saving = { invoice: next, amount: fromP(pv.extraSavingP), deadline: early[0].deadline };
    }
  }
  return { invoices: inv, total: fromP(totalP), overdue: inv.some((i) => i.status === 'overdue'), saving, next };
}

module.exports = { MONTHS, decorate, createPlan, assignPlan, runInvoiceGeneration, refreshOverdue, sendReminders, submitStudentPayment, approve, reject, recordPayment, adjust, invoicesFor, invoiceDetail, dues, report, dueSummary };
