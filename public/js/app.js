// Shared helpers: API calls, toasts, confirm modal, theme toggle, booking buttons, form validation.
(function () {
  'use strict';
  var csrf = (document.querySelector('meta[name="csrf-token"]') || {}).content || '';

  /** fetch wrapper -> always resolves to { success, message, data } */
  window.api = async function (method, url, body) {
    try {
      var res = await fetch(url, {
        method: method,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
      });
      if (res.status === 401) { window.location.href = '/login'; }
      try { return await res.json(); } catch (e) { return { success: false, message: 'Unexpected response from the server.' }; }
    } catch (e) {
      return { success: false, message: 'Network error. Check your connection and try again.' };
    }
  };

  var TOAST = {
    success: ['success', 'check-circle-fill'], danger: ['danger', 'x-octagon-fill'],
    warning: ['warning', 'exclamation-triangle-fill'], info: ['info', 'info-circle-fill'],
  };
  /** Bootstrap toast: success = green, danger = red, warning = yellow, info = light blue */
  window.toast = function (message, type) {
    var t = TOAST[type || 'success'] || TOAST.info;
    var box = document.getElementById('toastBox');
    var el = document.createElement('div');
    el.className = 'toast align-items-center border-0 text-bg-' + t[0];
    el.setAttribute('role', 'alert');
    el.setAttribute('aria-live', 'assertive');
    var wrap = document.createElement('div'); wrap.className = 'd-flex';
    var body = document.createElement('div'); body.className = 'toast-body';
    var icon = document.createElement('i'); icon.className = 'bi bi-' + t[1] + ' me-2'; icon.setAttribute('aria-hidden', 'true');
    body.append(icon, document.createTextNode(message || ''));
    var close = document.createElement('button'); close.type = 'button';
    close.className = 'btn-close me-2 m-auto' + (t[0] === 'warning' || t[0] === 'info' ? '' : ' btn-close-white');
    close.setAttribute('data-bs-dismiss', 'toast'); close.setAttribute('aria-label', 'Close');
    wrap.append(body, close); el.append(wrap); box.append(el);
    var inst = new bootstrap.Toast(el, { delay: 4500 });
    el.addEventListener('hidden.bs.toast', function () { el.remove(); });
    inst.show();
  };

  /** Red confirm modal. Resolves true/false. */
  window.confirmDanger = function (opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var modalEl = document.getElementById('confirmModal');
      var modal = bootstrap.Modal.getOrCreateInstance(modalEl);
      document.getElementById('confirmTitleText').textContent = opts.title || 'Are you sure?';
      document.getElementById('confirmBody').textContent = opts.message || 'This action cannot be undone.';
      var ok = document.getElementById('confirmOk');
      ok.textContent = opts.okText || 'Yes, continue';
      var done = false;
      function finish(v) { if (done) return; done = true; ok.removeEventListener('click', onOk); modalEl.removeEventListener('hidden.bs.modal', onHide); resolve(v); }
      function onOk() { finish(true); modal.hide(); }
      function onHide() { finish(false); }
      ok.addEventListener('click', onOk);
      modalEl.addEventListener('hidden.bs.modal', onHide);
      modal.show();
    });
  };

  /** Spinner on a button while a request runs. */
  window.setLoading = function (btn, on) {
    if (!btn) return;
    if (on) {
      btn.dataset.html = btn.innerHTML; btn.disabled = true;
      btn.innerHTML = '<span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>Please wait...';
    } else {
      btn.disabled = false; if (btn.dataset.html) btn.innerHTML = btn.dataset.html;
    }
  };

  // Light / dark toggle (saved in localStorage)
  var toggle = document.getElementById('themeToggle');
  function syncIcon() {
    if (!toggle) return;
    var dark = document.documentElement.getAttribute('data-bs-theme') === 'dark';
    toggle.innerHTML = '<i class="bi bi-' + (dark ? 'sun-fill' : 'moon-stars-fill') + '" aria-hidden="true"></i>';
  }
  if (toggle) {
    syncIcon();
    toggle.addEventListener('click', function () {
      var next = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-bs-theme', next);
      try { localStorage.setItem('theme', next); } catch (e) { /* ignore */ }
      syncIcon();
      if (window.Chart) { setTimeout(function () { window.location.reload(); }, 50); } // charts pick up new colours
    });
  }

  // Booking action buttons (check in / out, extend, cancel) - student pages and admin table
  document.addEventListener('click', async function (e) {
    var btn = e.target.closest('[data-booking-action]');
    if (!btn) return;
    var action = btn.dataset.bookingAction;
    if (action === 'cancel') {
      var ok = await confirmDanger({ title: 'Cancel booking?', message: btn.dataset.message || 'This will release the seat.', okText: 'Yes, cancel booking' });
      if (!ok) return;
    }
    setLoading(btn, true);
    var r = await api('POST', '/api/bookings/' + btn.dataset.id + '/' + action);
    toast(r.message, r.success ? 'success' : 'danger');
    if (r.success) { setTimeout(function () { window.location.reload(); }, 900); } else { setLoading(btn, false); }
  });

  // <form data-confirm="..."> asks first (red modal)
  document.addEventListener('submit', async function (e) {
    var f = e.target;
    if (!f.dataset || !f.dataset.confirm || f.dataset.confirmed) return;
    e.preventDefault();
    var ok = await confirmDanger({ message: f.dataset.confirm });
    if (ok) { f.dataset.confirmed = '1'; HTMLFormElement.prototype.submit.call(f); }
  });

  // Bootstrap validation styles: is-valid (green) / is-invalid (red)
  document.querySelectorAll('form.needs-validation').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      if (!form.checkValidity()) { e.preventDefault(); e.stopPropagation(); }
      form.classList.add('was-validated');
    });
    form.querySelectorAll('.is-invalid').forEach(function (inp) {
      inp.addEventListener('input', function () { inp.classList.remove('is-invalid'); });
    });
  });

  // Keep the bell badge fresh
  var badge = document.getElementById('notifBadge');
  if (badge) {
    setInterval(async function () {
      if (document.hidden) return;
      var r = await api('GET', '/api/notifications?limit=1');
      if (r.success) { var n = r.data.unread; badge.textContent = n > 99 ? '99+' : n; badge.classList.toggle('d-none', !n); }
    }, 30000);
  }

  // Collapsible desktop sidebar (remembered)
  try { if (localStorage.getItem('sidebar') === 'collapsed') document.body.classList.add('sidebar-collapsed'); } catch (e) { /* ignore */ }
  var sbt = document.getElementById('sidebarToggle');
  if (sbt) sbt.addEventListener('click', function () {
    var c = document.body.classList.toggle('sidebar-collapsed');
    try { localStorage.setItem('sidebar', c ? 'collapsed' : 'open'); } catch (e) { /* ignore */ }
  });

  // Mobile bottom bar: scroll the active item into view (horizontally only, never scrolls the page)
  var bn = document.getElementById('bnScroll');
  if (bn) {
    var act = bn.querySelector('.active');
    if (act) bn.scrollLeft = act.offsetLeft - (bn.clientWidth - act.clientWidth) / 2;
  }

  // Dismiss the urgent-notice banner (marks the notice as read)
  document.querySelectorAll('[data-urgent-dismiss]').forEach(function (b) {
    b.addEventListener('click', function () { api('POST', '/api/notices/' + b.dataset.urgentDismiss + '/read'); });
  });

  // Copy-to-clipboard buttons: <button data-copy="text">
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-copy]');
    if (!b) return;
    var done = function () { toast('Copied: ' + b.dataset.copy, 'success'); };
    if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy).then(done, function () { toast('Could not copy. Please copy it by hand.', 'warning'); });
    else toast('Copy is not available here. Please copy it by hand.', 'warning');
  });

  // Pages can ask for a periodic reload: <div data-autorefresh="30">
  var auto = document.querySelector('[data-autorefresh]');
  if (auto) { setTimeout(function () { window.location.reload(); }, (parseInt(auto.dataset.autorefresh, 10) || 30) * 1000); }
})();
