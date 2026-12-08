'use strict';
const QRCode = require('qrcode');

/** upi://pay link. Amount is a plain decimal string like "550.00". */
function upiLink({ pa, pn, am, tn }) {
  const q = [`pa=${encodeURIComponent(pa)}`, `pn=${encodeURIComponent(pn)}`, `am=${encodeURIComponent(am)}`, 'cu=INR', `tn=${encodeURIComponent(tn)}`];
  return `upi://pay?${q.join('&')}`;
}
const upiQr = (link) => QRCode.toDataURL(link, { width: 300, margin: 1, errorCorrectionLevel: 'M' });

module.exports = { upiLink, upiQr };
