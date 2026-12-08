// Seat map: date/slot/zone controls, live seat grid (polls every 10 s), selection panel, booking, waitlist.
(function () {
  'use strict';
  var cfgEl = document.getElementById('seatmap-config');
  if (!cfgEl) return;
  var cfg = JSON.parse(cfgEl.textContent);
  var $ = function (id) { return document.getElementById(id); };
  var pad = function (n) { return String(n).padStart(2, '0'); };

  var STATUS = {
    available: { cls: 'btn-success', icon: 'bi-check-lg', text: 'Available' },
    booked: { cls: 'btn-danger', icon: 'bi-x-lg', text: 'Booked' },
    reserved: { cls: 'btn-warning', icon: 'bi-bookmark-fill', text: 'Reserved' },
    blocked: { cls: 'btn-secondary', icon: 'bi-lock-fill', text: 'Blocked' },
    mine: { cls: 'btn-outline-primary seat-mine', icon: 'bi-person-check-fill', text: 'Your booking' },
  };

  var state = {
    date: cfg.today, slot: null, start: pad(cfg.openHour) + ':00', end: pad(Math.min(cfg.openHour + 2, cfg.closeHour)) + ':00',
    zone: 'all', selected: null, selectedLabel: '', seats: [], win: null, loading: false,
    filters: { socket: false, window: false, quiet: false },
  };

  /* ---------- controls ---------- */
  function slotIsOver(s) { return state.date === cfg.today && s.end <= cfg.nowHM; }

  function buildSlotOptions() {
    var sel = $('slotSelect');
    sel.innerHTML = '';
    cfg.slots.forEach(function (s) {
      var o = document.createElement('option');
      o.value = s.id; o.textContent = s.name + ' (' + s.start + ' - ' + s.end + ')';
      if (slotIsOver(s)) { o.disabled = true; o.textContent += ' - over'; }
      sel.append(o);
    });
    if (cfg.allowCustom) {
      var c = document.createElement('option'); c.value = 'custom'; c.textContent = 'Custom hours...'; sel.append(c);
    }
    var firstOpen = Array.prototype.find.call(sel.options, function (o) { return !o.disabled; });
    var current = Array.prototype.find.call(sel.options, function (o) { return o.value === state.slot && !o.disabled; });
    state.slot = current ? current.value : (firstOpen ? firstOpen.value : 'custom');
    if (state.date === cfg.today && !current) {
      var live = cfg.slots.find(function (s) { return s.start <= cfg.nowHM && cfg.nowHM < s.end; });
      if (live) state.slot = live.id;
    }
    sel.value = state.slot;
    toggleCustom();
  }

  function buildHourOptions() {
    var s = $('startHour'); var e = $('endHour');
    for (var h = cfg.openHour; h < cfg.closeHour; h++) { s.append(new Option(pad(h) + ':00', pad(h) + ':00')); }
    for (var k = cfg.openHour + 1; k <= cfg.closeHour; k++) { e.append(new Option(pad(k) + ':00', pad(k) + ':00')); }
    s.value = state.start; e.value = state.end;
  }

  function toggleCustom() { $('customRange').classList.toggle('d-none', state.slot !== 'custom'); }

  function params() {
    var p = new URLSearchParams({ date: state.date, slot: state.slot });
    if (state.slot === 'custom') { p.set('start', state.start); p.set('end', state.end); }
    return p;
  }

  /* ---------- data ---------- */
  function showHoliday() {
    var h = (cfg.holidays || {})[state.date]; var box = $('holidayBanner');
    if (!h) { box.classList.add('d-none'); return; }
    $('holidayText').textContent = h.type === 'closed' ? 'The library is closed on this day (' + h.title + '). Booking is not possible.' : 'Special hours on this day (' + h.title + '): ' + h.open + ' - ' + h.close + '.';
    box.className = 'alert d-flex ' + (h.type === 'closed' ? 'alert-danger' : 'alert-warning');
  }

  async function load(silent) {
    if (state.loading) return;
    state.loading = true;
    if (!silent) {
      $('seatGrid').innerHTML = '<div class="text-center py-5"><div class="spinner-border text-primary" role="status"><span class="visually-hidden">Loading seats</span></div></div>';
    }
    var r = await api('GET', '/api/seats?' + params());
    state.loading = false;
    if (!r.success) {
      if (!silent) { toast(r.message, 'danger'); $('seatGrid').replaceChildren(); }
      return;
    }
    state.seats = r.data.seats;
    state.win = r.data.window;
    if (state.selected) {
      var cur = state.seats.find(function (s) { return s.id === state.selected; });
      if (!cur || cur.status !== 'available') {
        toast('Seat ' + state.selectedLabel + ' is no longer available.', 'warning');
        state.selected = null;
      }
    }
    render();
  }

  /* ---------- rendering ---------- */
  function matches(s) {
    var f = state.filters;
    return (!f.socket || s.socket) && (!f.window || s.window) && (!f.quiet || s.quiet);
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function renderTabs() {
    var ul = $('zoneTabs');
    ul.innerHTML = '';
    [{ id: 'all', name: 'All zones' }].concat(cfg.zones).forEach(function (z) {
      var free = state.seats.filter(function (s) { return (z.id === 'all' || s.zone_id === z.id) && s.status === 'available'; }).length;
      var li = el('li', 'nav-item');
      var b = el('button', 'nav-link' + (String(state.zone) === String(z.id) ? ' active' : ''));
      b.type = 'button'; b.dataset.zone = z.id; b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(state.zone) === String(z.id));
      b.append(document.createTextNode(z.name + ' '));
      b.append(el('span', 'badge ' + (free ? 'text-bg-success' : 'text-bg-danger'), String(free)));
      li.append(b); ul.append(li);
    });
  }

  function seatButton(s) {
    var sel = state.selected === s.id;
    var st = STATUS[s.status];
    var b = el('button', 'btn seat ' + (sel ? 'btn-primary seat-selected' : st.cls));
    b.type = 'button'; b.dataset.seat = s.id;
    var i = el('i', 'bi ' + (sel ? 'bi-check-circle-fill' : st.icon)); i.setAttribute('aria-hidden', 'true');
    b.append(el('span', '', s.label), i);
    if (s.socket) { var f = el('i', 'bi bi-plug-fill feat'); f.setAttribute('aria-hidden', 'true'); b.append(f); }
    var feats = [s.socket && 'power socket', s.window && 'window', s.quiet && 'quiet'].filter(Boolean).join(', ');
    var label = 'Seat ' + s.label + ', ' + s.zone_name + ': ' + (sel ? 'selected' : st.text.toLowerCase()) + (feats ? ' (' + feats + ')' : '') + (s.reason && s.status !== 'available' ? ' - ' + s.reason : '');
    b.title = label; b.setAttribute('aria-label', label);
    if (s.status !== 'available') { b.classList.add('disabled'); b.setAttribute('aria-disabled', 'true'); b.tabIndex = -1; }
    if (!matches(s)) b.classList.add('seat-dim');
    return b;
  }

  function renderGrid() {
    var grid = $('seatGrid');
    var frag = document.createDocumentFragment();
    var zones = state.zone === 'all' ? cfg.zones : cfg.zones.filter(function (z) { return String(z.id) === String(state.zone); });
    zones.forEach(function (z) {
      var zs = state.seats.filter(function (s) { return s.zone_id === z.id; });
      if (!zs.length) return;
      var sec = el('section', 'mb-4');
      var free = zs.filter(function (s) { return s.status === 'available'; }).length;
      var h = el('h2', 'h6 mb-3');
      var ic = el('i', 'bi ' + (z.quiet ? 'bi-volume-mute-fill' : 'bi-people-fill') + ' text-primary me-1'); ic.setAttribute('aria-hidden', 'true');
      h.append(ic, document.createTextNode(z.name + ' '), el('span', 'text-body-secondary fw-normal', '(' + free + ' free of ' + zs.length + ')'));
      sec.append(h);
      var rows = {};
      zs.forEach(function (s) { (rows[s.row_no] = rows[s.row_no] || []).push(s); });
      Object.keys(rows).forEach(function (r) {
        var line = el('div', 'seat-row mb-2');
        line.append(el('span', 'row-label', rows[r][0].label.replace(/\d+$/, '')));
        var box = el('div', 'd-flex flex-wrap gap-2');
        rows[r].forEach(function (s) { box.append(seatButton(s)); });
        line.append(box); sec.append(line);
      });
      frag.append(sec);
    });
    grid.replaceChildren(frag);
    if (!grid.children.length) {
      grid.append(el('div', 'text-center text-body-secondary py-5', 'No seats have been set up for this zone yet.'));
    }
  }

  function renderSummary() {
    var list = state.zone === 'all' ? state.seats : state.seats.filter(function (s) { return String(s.zone_id) === String(state.zone); });
    var c = { available: 0, booked: 0, reserved: 0, blocked: 0, mine: 0 };
    list.forEach(function (s) { c[s.status]++; });
    var box = $('seatSummary'); box.innerHTML = '';
    [['available', 'success', 'free'], ['booked', 'danger', 'booked'], ['reserved', 'warning', 'reserved'], ['blocked', 'secondary', 'blocked']].forEach(function (x) {
      if (c[x[0]] || x[0] === 'available') box.append(el('span', 'badge text-bg-' + x[1], c[x[0]] + ' ' + x[2]));
    });
    if (c.mine) box.append(el('span', 'badge text-bg-primary', 'You have a seat'));
    $('waitBox').classList.toggle('d-none', c.available > 0 || list.length === 0 || c.mine > 0);
  }

  function renderPanel() {
    var s = state.seats.find(function (x) { return x.id === state.selected; });
    var panel = $('seatPanel');
    $('panelEmpty').classList.toggle('d-none', !!s);
    $('panelDetails').classList.toggle('d-none', !s);
    panel.classList.toggle('has-selection', !!s);
    if (!s) return;
    state.selectedLabel = s.label;
    $('pSeat').textContent = 'Seat ' + s.label;
    $('pZone').textContent = s.zone_name;
    var f = $('pFeatures'); f.innerHTML = '';
    if (s.socket) f.append(el('span', 'badge text-bg-info', 'Power socket'));
    if (s.window) f.append(el('span', 'badge text-bg-info', 'Window'));
    if (s.quiet) f.append(el('span', 'badge text-bg-info', 'Quiet'));
    if (!f.children.length) f.append(el('span', 'text-body-secondary small', 'Standard seat'));
    $('pWhen').textContent = state.date + ' · ' + (state.win ? state.win.label : '');
  }

  function render() {
    $('windowLabel').textContent = state.win ? state.win.label : '';
    showHoliday(); renderTabs(); renderSummary(); renderGrid(); renderPanel();
  }

  /* ---------- events ---------- */
  $('dateInput').addEventListener('change', function (e) {
    var v = e.target.value;
    if (!v || v < cfg.today || v > cfg.maxDate) { toast('Choose a date between ' + cfg.today + ' and ' + cfg.maxDate + '.', 'warning'); e.target.value = state.date; return; }
    state.date = v; state.selected = null; buildSlotOptions(); load();
  });
  $('slotSelect').addEventListener('change', function (e) { state.slot = e.target.value; state.selected = null; toggleCustom(); load(); });
  $('startHour').addEventListener('change', function (e) {
    state.start = e.target.value;
    if (state.end <= state.start) { var n = pad(parseInt(state.start, 10) + 1) + ':00'; state.end = n; $('endHour').value = n; }
    state.selected = null; load();
  });
  $('endHour').addEventListener('change', function (e) {
    state.end = e.target.value;
    if (state.end <= state.start) { toast('End time must be after the start time.', 'warning'); state.end = pad(parseInt(state.start, 10) + 1) + ':00'; e.target.value = state.end; }
    state.selected = null; load();
  });
  $('zoneTabs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-zone]'); if (!b) return;
    state.zone = b.dataset.zone; render();
  });
  [['fSocket', 'socket'], ['fWindow', 'window'], ['fQuiet', 'quiet']].forEach(function (x) {
    $(x[0]).addEventListener('change', function (e) { state.filters[x[1]] = e.target.checked; renderGrid(); });
  });
  $('seatGrid').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-seat]');
    if (!b || b.classList.contains('disabled')) return;
    var id = parseInt(b.dataset.seat, 10);
    state.selected = state.selected === id ? null : id;
    renderGrid(); renderPanel();
  });

  var confirmBtn = $('confirmBtn');
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async function () {
      if (!state.selected) return;
      setLoading(confirmBtn, true);
      var r = await api('POST', '/api/bookings', { seat_id: state.selected, date: state.date, slot: state.slot, start: state.start, end: state.end });
      if (r.success) {
        toast(r.message, 'success');
        setTimeout(function () { window.location.href = r.data.redirect; }, 700);
      } else {
        toast(r.message, 'danger');
        setLoading(confirmBtn, false);
        state.selected = null; load(true);
      }
    });
  }

  $('waitBtn').addEventListener('click', async function (e) {
    setLoading(e.currentTarget, true);
    var body = { date: state.date, slot: state.slot, start: state.start, end: state.end, zone_id: state.zone === 'all' ? null : state.zone };
    var r = await api('POST', '/api/waitlist', body);
    toast(r.message, r.success ? 'success' : 'danger');
    setLoading(e.currentTarget, false);
  });

  /* ---------- start ---------- */
  buildSlotOptions();
  buildHourOptions();
  load();
  setInterval(function () { if (!document.hidden) load(true); }, 10000); // live refresh
})();
