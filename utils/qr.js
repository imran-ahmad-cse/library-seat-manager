'use strict';
const QRCode = require('qrcode');

/** Returns a PNG data-URL whose payload is the check-in link for a booking code. */
async function bookingQr(code) {
  const base = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
  const url = `${base}/checkin?code=${encodeURIComponent(code)}`;
  return QRCode.toDataURL(url, { width: 320, margin: 1, errorCorrectionLevel: 'M' });
}

module.exports = { bookingQr };
