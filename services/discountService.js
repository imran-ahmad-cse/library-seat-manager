'use strict';
// All discount maths lives here. Money is handled in integer paise (never floats) and rounded once.
const db = require('../config/db');
const D = require('../utils/dateHelpers');
const { AppError } = require('../utils/validators');
const settingsService = require('./settingsService');
const audit = require('./auditService');
const notifications = require('./notificationService');

const toP = (v) => Math.round(Number(v || 0) * 100);
const fromP = (p) => (p / 100).toFixed(2);

function lineAmountP(c, baseP) {
  let a = c.dtype === 'percent' ? Math.round((baseP * Number(c.value)) / 100) : toP(c.value);
  if (c.max_cap !== null && c.max_cap !== undefined && Number(c.max_cap) > 0) a = Math.min(a, toP(c.max_cap));
  return Math.max(Math.min(a, baseP), 0);
}

/**
 * Pick the discounts that apply. Stacking OFF: only the single best one. Stacking ON: all of them,
 * but the total can never exceed discount_max_pct of the base (or the base itself).
 */
function combine(cands, baseP, S) {
  const lines = cands.map((c) => ({ ...c, amountP: lineAmountP(c, baseP) })).filter((l) => l.amountP > 0).sort((a, b) => b.amountP - a.amountP);
  if (!lines.length) return { lines: [], totalP: 0 };
  if (!S.discount_stacking) return { lines: [lines[0]], totalP: lines[0].amountP };
  const capP = Math.min(Math.round((baseP * S.discount_max_pct) / 100), baseP);
  let total = 0; const out = [];
  for (const l of lines) {
    const room = capP - total;
    if (room <= 0) break;
    const a = Math.min(l.amountP, room);
    out.push({ ...l, amountP: a }); total += a;
  }
  return { lines: out, totalP: total };
}

async function validateCoupon(conn, { code, userId, planId, baseP, asOf }) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) throw new AppError('Enter a coupon code.');
  const [c] = await db.run(conn, "SELECT * FROM fee_discounts WHERE kind = 'coupon' AND code = ?", [clean]);
  if (!c || c.approval !== 'approved') throw new AppError('This coupon code is not valid.', 404);
  if (c.status === 'paused') throw new AppError('This coupon is paused right now.', 409);
  if (c.status === 'expired' || (c.valid_to && c.valid_to < asOf) || (c.valid_from && c.valid_from > asOf)) throw new AppError('This coupon has expired or is not active yet.', 409);
  if (c.plan_id && c.plan_id !== planId) throw new AppError('This coupon does not apply to your fee plan.', 409);
  if (baseP < toP(c.min_amount)) throw new AppError(`This coupon needs an invoice of at least INR ${Number(c.min_amount).toFixed(2)}.`, 409);
  if (c.usage_limit !== null && c.used_count >= c.usage_limit) throw new AppError('This coupon has been fully used.', 409);
  const [{ n }] = await db.run(conn, 'SELECT COUNT(*) AS n FROM fee_coupon_uses WHERE discount_id = ? AND user_id = ?', [c.id, userId]);
  if (n >= c.per_student_limit) throw new AppError('You have already used this coupon.', 409);
  return { discount_id: c.id, name: `Coupon ${c.code}`, kind: 'coupon', dtype: c.dtype, value: c.value, max_cap: c.max_cap };
}

/** Candidates known when the invoice is created: plan, seasonal, advance (multi-cycle) and the student's own discounts. */
async function creationCandidates(conn, { userId, planId, cycles, asOf }) {
  const out = [];
  const defs = await db.run(conn,
    `SELECT * FROM fee_discounts WHERE status = 'active' AND approval = 'approved' AND kind IN ('plan','seasonal','advance')
        AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)`, [asOf, asOf]);
  for (const d of defs) {
    if (d.kind === 'plan' && d.plan_id !== planId) continue;
    if (d.plan_id && d.plan_id !== planId) continue;
    if (d.kind === 'advance' && !(cycles > 1 && cycles >= d.min_cycles)) continue;
    out.push({ discount_id: d.id, name: d.name, kind: d.kind, dtype: d.dtype, value: d.value, max_cap: d.max_cap });
  }
  const sds = await db.run(conn,
    `SELECT sd.id AS sd_id, sd.once, sd.reason, d.id AS discount_id, d.name, d.dtype, d.value, d.max_cap
       FROM student_discounts sd JOIN fee_discounts d ON d.id = sd.discount_id
      WHERE sd.user_id = ? AND sd.status = 'approved' AND d.status = 'active' AND d.approval = 'approved'
        AND (sd.valid_from IS NULL OR sd.valid_from <= ?) AND (sd.valid_to IS NULL OR sd.valid_to >= ?)`, [userId, asOf, asOf]);
  sds.forEach((s) => out.push({ discount_id: s.discount_id, name: s.name, kind: 'student', dtype: s.dtype, value: s.value, max_cap: s.max_cap, sd_id: s.sd_id, once: s.once, reason: s.reason }));
  return out;
}

/** Early-payment discounts that still apply on `asOf`. */
async function earlyCandidates(conn, { planId, dueDate, asOf }) {
  const defs = await db.run(conn,
    `SELECT * FROM fee_discounts WHERE kind = 'early' AND status = 'active' AND approval = 'approved' AND early_days > 0
        AND (valid_from IS NULL OR valid_from <= ?) AND (valid_to IS NULL OR valid_to >= ?)`, [asOf, asOf]);
  const out = [];
  for (const d of defs) {
    if (d.plan_id && d.plan_id !== planId) continue;
    const deadline = D.fmtDate(D.addMinutes(D.parseDT(dueDate), -d.early_days * 24 * 60));
    if (asOf > deadline) continue;
    out.push({ discount_id: d.id, name: d.name, kind: 'early', dtype: d.dtype, value: d.value, max_cap: d.max_cap, deadline });
  }
  return out;
}

async function activeLines(conn, invoiceId) {
  return db.run(conn, 'SELECT * FROM invoice_discount_lines WHERE invoice_id = ? AND is_active = 1 ORDER BY id', [invoiceId]);
}

/** What would this invoice cost if paid on `asOf` (optionally with a coupon)? Read-only. */
async function preview(conn, inv, { coupon = '', asOf = D.todayStr(), S = null } = {}) {
  S = S || await settingsService.getSettings(conn);
  const baseP = toP(inv.base_amount);
  const cands = (await activeLines(conn, inv.id)).map((l) => ({ discount_id: l.discount_id, name: l.name, kind: l.kind, dtype: 'flat', value: l.amount, max_cap: null, reason: l.reason, existing: true }));
  const early = await earlyCandidates(conn, { planId: inv.plan_id, dueDate: inv.due_date, asOf });
  cands.push(...early);
  if (coupon) cands.push(await validateCoupon(conn, { code: coupon, userId: inv.user_id, planId: inv.plan_id, baseP, asOf }));
  const { lines, totalP } = combine(cands, baseP, S);
  const lateP = toP(inv.late_fee);
  const lateEffP = S.discount_on_late_fee && baseP ? Math.max(lateP - Math.round((lateP * totalP) / baseP), 0) : lateP;
  const totalDue = Math.max(baseP + toP(inv.extra_amount) - totalP + lateEffP - toP(inv.adjust_total), 0);
  const payableP = Math.max(totalDue - toP(inv.paid_amount), 0);
  const currentP = toP(inv.discount_total);
  return { lines: lines.map((l) => ({ ...l, amount: fromP(l.amountP) })), discountP: totalP, discount: fromP(totalP), extraSavingP: Math.max(totalP - currentP, 0), payableP, payable: fromP(payableP), late: fromP(lateEffP), earlyOffers: early };
}

/** Saves the discount lines for an invoice (keeps old lines as inactive history). */
async function saveLines(conn, invoiceId, baseP, extraP, result, actorId) {
  await db.run(conn, 'UPDATE invoice_discount_lines SET is_active = 0 WHERE invoice_id = ? AND is_active = 1', [invoiceId]);
  const now = D.nowStr();
  for (const l of result.lines) {
    await db.run(conn,
      'INSERT INTO invoice_discount_lines (invoice_id, discount_id, name, kind, dtype, value, amount, reason, applied_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [invoiceId, l.discount_id || null, l.name, l.kind, l.dtype, l.value, fromP(l.amountP), l.reason || null, actorId || null, now]);
  }
  await db.run(conn, 'UPDATE fee_invoices SET discount_total = ?, net_amount = ? WHERE id = ?', [fromP(result.totalP), fromP(Math.max(baseP + extraP - result.totalP, 0)), invoiceId]);
}

/** At payment approval: lock in early-payment + coupon discounts using the date the student paid. Returns coupon discount id if used. */
async function finalize(conn, inv, { coupon, asOf, actorId, S }) {
  const baseP = toP(inv.base_amount);
  const cands = (await activeLines(conn, inv.id)).map((l) => ({ discount_id: l.discount_id, name: l.name, kind: l.kind, dtype: 'flat', value: l.amount, max_cap: null, reason: l.reason }));
  cands.push(...await earlyCandidates(conn, { planId: inv.plan_id, dueDate: inv.due_date, asOf }));
  if (coupon) cands.push(await validateCoupon(conn, { code: coupon, userId: inv.user_id, planId: inv.plan_id, baseP, asOf }));
  const result = combine(cands, baseP, S);
  if (result.totalP !== toP(inv.discount_total) || result.lines.length !== (await activeLines(conn, inv.id)).length) {
    await saveLines(conn, inv.id, baseP, toP(inv.extra_amount), result, actorId);
  }
  const used = result.lines.find((l) => l.kind === 'coupon');
  return used ? used.discount_id : null;
}

/* ---------------- admin: definitions ---------------- */
async function create(d, actor, ip) {
  const kind = d.kind;
  if (!['plan', 'advance', 'early', 'coupon', 'seasonal'].includes(kind)) throw new AppError('Choose a discount kind.');
  const dtype = d.dtype === 'flat' ? 'flat' : 'percent';
  const value = Number(d.value);
  if (!(value > 0) || (dtype === 'percent' && value > 100)) throw new AppError(dtype === 'percent' ? 'Percent must be between 0 and 100.' : 'Enter a flat amount above 0.');
  const name = String(d.name || '').trim();
  if (name.length < 3 || name.length > 100) throw new AppError('Give the discount a name (3-100 characters).');
  const planId = parseInt(d.plan_id, 10) || null;
  if (kind === 'plan' && !planId) throw new AppError('A plan discount needs a fee plan.');
  const earlyDays = parseInt(d.early_days, 10) || 0;
  if (kind === 'early' && earlyDays < 1) throw new AppError('Early-payment discounts need "days before due date" of 1 or more.');
  const minCycles = parseInt(d.min_cycles, 10) || 1;
  if (kind === 'advance' && minCycles < 2) throw new AppError('Advance-payment discounts need at least 2 cycles.');
  let code = null;
  if (kind === 'coupon') {
    code = String(d.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{3,20}$/.test(code)) throw new AppError('Coupon code must be 3-20 letters or numbers.');
  }
  const date = (v) => (v && D.isValidDate(v) ? v : null);
  try {
    const res = await db.query(
      `INSERT INTO fee_discounts (name, kind, dtype, value, max_cap, valid_from, valid_to, plan_id, min_amount, min_cycles, early_days, code, is_public, usage_limit, per_student_limit, status, approval, created_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', 'approved', ?, ?)`,
      [name, kind, dtype, value.toFixed(2), Number(d.max_cap) > 0 ? Number(d.max_cap).toFixed(2) : null, date(d.valid_from), date(d.valid_to), planId, (Number(d.min_amount) || 0).toFixed(2), minCycles, earlyDays, code,
        d.is_public ? 1 : 0, parseInt(d.usage_limit, 10) > 0 ? parseInt(d.usage_limit, 10) : null, Math.max(parseInt(d.per_student_limit, 10) || 1, 1), actor.id, D.nowStr()]);
    await audit.log({ userId: actor.id, action: 'discount_created', entity: 'discount', entityId: res.insertId, details: `${kind} ${name} ${dtype} ${value}`, ip });
    return res.insertId;
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw new AppError('That coupon code is already in use.', 409);
    throw e;
  }
}

async function setStatus(id, action, actor, ip) {
  const map = { pause: ['status', 'paused'], resume: ['status', 'active'], expire: ['status', 'expired'], approve: ['approval', 'approved'], reject: ['approval', 'rejected'] };
  if (!map[action]) throw new AppError('Unknown action.');
  const [col, val] = map[action];
  const res = await db.query(`UPDATE fee_discounts SET ${col} = ? WHERE id = ?`, [val, id]);
  if (!res.affectedRows) throw new AppError('Discount not found.', 404);
  if (col === 'approval') {
    const sds = await db.query('SELECT id, user_id FROM student_discounts WHERE discount_id = ? AND status = ?', [id, 'pending']);
    await db.query('UPDATE student_discounts SET status = ?, approved_by = ? WHERE discount_id = ? AND status = ?', [val === 'approved' ? 'approved' : 'revoked', actor.id, id, 'pending']);
    for (const s of sds) await notifications.create(s.user_id, val === 'approved' ? 'success' : 'warning', val === 'approved' ? 'Discount approved' : 'Discount not approved', val === 'approved' ? 'A fee discount was approved for you.' : 'A proposed fee discount was not approved.', '/fees');
  }
  await audit.log({ userId: actor.id, action: `discount_${action}`, entity: 'discount', entityId: id, ip });
}

/** Manual discount for ONE student. Staff above the limit need admin approval. */
async function assignToStudent(d, actor, ip) {
  const S = await settingsService.getSettings();
  const [u] = await db.query("SELECT id, name FROM users WHERE role = 'student' AND (id = ? OR email = ? OR member_no = ?) LIMIT 1", [parseInt(d.user, 10) || 0, String(d.user || '').toLowerCase(), String(d.user || '')]);
  if (!u) throw new AppError('Student not found.', 404);
  const dtype = d.dtype === 'flat' ? 'flat' : 'percent';
  const value = Number(d.value);
  if (!(value > 0) || (dtype === 'percent' && value > 100)) throw new AppError('Enter a valid discount value.');
  const reason = String(d.reason || '').trim();
  if (reason.length < 5) throw new AppError('A reason is required for manual discounts (at least 5 characters).');
  const needsApproval = actor.role !== 'admin' && ((dtype === 'percent' && value > S.staff_discount_pct) || (dtype === 'flat' && value > S.staff_discount_amount));
  const approval = needsApproval ? 'pending' : 'approved';
  const date = (v) => (v && D.isValidDate(v) ? v : null);
  const def = await db.query(
    "INSERT INTO fee_discounts (name, kind, dtype, value, status, approval, created_by, created_at) VALUES (?, 'student', ?, ?, 'active', ?, ?, ?)",
    [`Manual: ${reason}`.slice(0, 100), dtype, value.toFixed(2), approval, actor.id, D.nowStr()]);
  await db.query(
    'INSERT INTO student_discounts (discount_id, user_id, once, valid_from, valid_to, reason, status, created_by, approved_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [def.insertId, u.id, d.once ? 1 : 0, date(d.valid_from), date(d.valid_to), reason.slice(0, 255), approval === 'approved' ? 'approved' : 'pending', actor.id, approval === 'approved' ? actor.id : null, D.nowStr()]);
  await audit.log({ userId: actor.id, action: 'student_discount_assigned', entity: 'user', entityId: u.id, details: `${dtype} ${value} (${approval}): ${reason}`, ip });
  if (needsApproval) await notifications.notifyStaff('info', 'Discount needs approval', `${actor.name} proposed a discount for ${u.name}.`, '/admin/discounts');
  else await notifications.create(u.id, 'success', 'Discount added', 'A fee discount was added to your account. It applies to your next invoice.', '/fees');
  return { student: u.name, pending: needsApproval };
}

async function revokeStudent(sdId, actor, ip) {
  const r = await db.query("UPDATE student_discounts SET status = 'revoked' WHERE id = ? AND status IN ('approved','pending')", [sdId]);
  if (!r.affectedRows) throw new AppError('That discount cannot be revoked (already used or revoked).', 409);
  await audit.log({ userId: actor.id, action: 'student_discount_revoked', entity: 'student_discount', entityId: sdId, ip });
}

async function list() {
  const defs = await db.query('SELECT d.*, p.name AS plan_name, u.name AS creator FROM fee_discounts d LEFT JOIN fee_plans p ON p.id = d.plan_id LEFT JOIN users u ON u.id = d.created_by ORDER BY (d.approval = \'pending\') DESC, d.id DESC');
  const sds = await db.query(
    `SELECT sd.*, u.name AS student, d.dtype, d.value, c.name AS creator FROM student_discounts sd JOIN users u ON u.id = sd.user_id JOIN fee_discounts d ON d.id = sd.discount_id LEFT JOIN users c ON c.id = sd.created_by ORDER BY sd.id DESC LIMIT 100`);
  return { defs, sds };
}

module.exports = { toP, fromP, combine, validateCoupon, creationCandidates, earlyCandidates, preview, finalize, saveLines, create, setStatus, assignToStudent, revokeStudent, list };
