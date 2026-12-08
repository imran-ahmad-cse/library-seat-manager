'use strict';
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const D = require('../utils/dateHelpers');
const db = require('../config/db');
const feeService = require('./feeService');
const settingsService = require('./settingsService');
const { AppError } = require('../utils/validators');

const inr = (v) => `INR ${Number(v).toFixed(2)}`;

/** Streams a numbered PDF receipt for an approved payment. */
async function receipt(res, paymentId, viewer) {
  const [p] = await db.query(
    `SELECT p.*, u.name AS student, u.email, u.member_no FROM fee_payments p JOIN users u ON u.id = p.user_id WHERE p.id = ? AND p.status = 'approved'`, [paymentId]);
  if (!p || (p.user_id !== viewer.id && !['admin', 'staff'].includes(viewer.role))) throw new AppError('Receipt not found.', 404);
  const S = await settingsService.getSettings();
  const detail = await feeService.invoiceDetail(p.invoice_id, S);
  const { inv, lines } = detail;
  const doc = new PDFDocument({ size: 'A4', margin: 50 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${p.receipt_no}.pdf"`);
  doc.pipe(res);
  doc.fontSize(20).text(process.env.LIBRARY_NAME || 'Library', { align: 'center' });
  doc.fontSize(12).fillColor('#555').text('Fee Receipt', { align: 'center' }).moveDown();
  doc.fillColor('#000').fontSize(11);
  doc.text(`Receipt no: ${p.receipt_no}`).text(`Date: ${D.dispDateTime(p.reviewed_at || p.created_at)}`);
  doc.text(`Student: ${p.student}${p.member_no ? ` (${p.member_no})` : ''}`).text(`Invoice: ${inv.invoice_no}  -  ${inv.period_label}`);
  doc.text(`Payment method: ${p.method.toUpperCase()}${p.utr ? `   Ref/UTR: ${p.utr}` : ''}`).moveDown();
  const row = (a, b, bold) => { doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(a, 50, doc.y, { continued: true, width: 350 }).text(b, { align: 'right' }); };
  row('Plan fee', inr(inv.base_amount));
  if (Number(inv.extra_amount) > 0) row('Registration / deposit', inr(inv.extra_amount));
  lines.filter((l) => l.is_active).forEach((l) => row(`  Discount: ${l.name}`, `- ${inr(l.amount)}`));
  if (Number(inv.late_eff) > 0) row('Late fee', inr(inv.late_eff));
  if (Number(inv.adjust_total) > 0) row('Waiver / adjustment', `- ${inr(inv.adjust_total)}`);
  doc.moveDown(0.3);
  row('Total payable', inr(inv.total), true);
  row('Paid in total so far', inr(inv.paid_amount));
  row('Balance due', inr(inv.due), true);
  doc.moveDown().font('Helvetica-Bold').fontSize(14).text(`Amount received now: ${inr(p.amount)}`);
  if (Number(inv.discount_total) > 0) doc.font('Helvetica').fontSize(11).fillColor('#198754').text(`You saved ${inr(inv.discount_total)} on this invoice.`);
  const qr = await QRCode.toBuffer(`${p.receipt_no}|${inv.invoice_no}|${p.amount}`, { width: 120, margin: 1 });
  doc.image(qr, 450, 640, { width: 90 });
  doc.fillColor('#777').fontSize(9).text('This is a computer generated receipt.', 50, 740, { align: 'center' });
  doc.end();
}

/** Simple ID card PDF (member number + QR, no photo). */
async function idCard(res, user) {
  const doc = new PDFDocument({ size: [340, 215], margin: 14 });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="library-id.pdf"');
  doc.pipe(res);
  doc.rect(0, 0, 340, 44).fill('#0d6efd');
  doc.fillColor('#fff').fontSize(14).text(process.env.LIBRARY_NAME || 'Library', 14, 14, { width: 312, align: 'center' });
  doc.fillColor('#000').fontSize(15).text(user.name, 14, 62, { width: 220 });
  doc.fontSize(10).fillColor('#444').text(`Member no: ${user.member_no || `LIB-${String(user.id).padStart(5, '0')}`}`).text(user.email).text(`Role: ${user.role}`);
  if (user.emergency_contact) doc.text(`Emergency: ${user.emergency_contact}`);
  const qr = await QRCode.toBuffer(`MEMBER:${user.member_no || user.id}`, { width: 130, margin: 1 });
  doc.image(qr, 232, 60, { width: 96 });
  doc.fontSize(8).fillColor('#777').text('Valid only with active membership.', 14, 190);
  doc.end();
}

module.exports = { receipt, idCard };
