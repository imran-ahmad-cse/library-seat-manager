// Check-in page: type a code or scan the booking QR code.
(function () {
  'use strict';
  var input = document.getElementById('codeInput');
  var btn = document.getElementById('checkinBtn');
  var scanBtn = document.getElementById('scanBtn');
  var reader = document.getElementById('qr-reader');
  var scanner = null;

  function extractCode(text) {
    try { var u = new URL(text); return (u.searchParams.get('code') || '').toUpperCase(); } catch (e) { /* not a URL */ }
    return String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  async function checkin() {
    var code = extractCode(input.value);
    if (code.length < 6) { toast('Enter the 8-character booking code.', 'warning'); input.focus(); return; }
    setLoading(btn, true);
    var r = await api('POST', '/api/bookings/checkin-code', { code: code });
    toast(r.message, r.success ? 'success' : 'danger');
    if (r.success) { setTimeout(function () { window.location.href = '/my-bookings'; }, 1200); } else { setLoading(btn, false); }
  }

  async function stopScan() {
    if (scanner) { try { await scanner.stop(); scanner.clear(); } catch (e) { /* already stopped */ } scanner = null; }
    reader.classList.add('d-none');
    scanBtn.innerHTML = '<i class="bi bi-camera me-1"></i>Scan QR code';
  }

  scanBtn.addEventListener('click', async function () {
    if (scanner) { stopScan(); return; }
    if (!window.Html5Qrcode) { toast('The scanner could not load. Type your code instead.', 'warning'); return; }
    reader.classList.remove('d-none');
    scanBtn.innerHTML = '<i class="bi bi-x-circle me-1"></i>Stop scanning';
    scanner = new Html5Qrcode('qr-reader');
    try {
      await scanner.start({ facingMode: 'environment' }, { fps: 10, qrbox: { width: 220, height: 220 } }, function (text) {
        input.value = extractCode(text);
        stopScan().then(checkin);
      }, function () { /* no code in frame yet */ });
    } catch (e) {
      scanner = null; reader.classList.add('d-none');
      scanBtn.innerHTML = '<i class="bi bi-camera me-1"></i>Scan QR code';
      toast('Camera not available. Allow camera access (HTTPS needed) or type the code.', 'danger');
    }
  });

  btn.addEventListener('click', checkin);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') checkin(); });
  input.addEventListener('input', function () { input.value = input.value.toUpperCase(); });
})();
