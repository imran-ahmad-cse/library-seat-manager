// Admin pages: dashboard charts, report charts, layout modals, settings slot rows.
(function () {
  'use strict';
  var css = function (n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); };
  var ZONE_COLORS = function () { return [css('--bs-primary'), css('--bs-success'), css('--bs-warning'), css('--bs-danger'), css('--bs-info'), css('--bs-secondary')]; };
  var charts = {};

  function chartDefaults() {
    if (!window.Chart) return false;
    Chart.defaults.color = css('--bs-body-color');
    Chart.defaults.borderColor = css('--bs-border-color');
    return true;
  }

  /* ---------- dashboard ---------- */
  function hourColors(values, capacity) {
    return values.map(function (v) {
      var ratio = capacity ? v / capacity : 0;
      return ratio >= 0.9 ? css('--bs-danger') : (ratio >= 0.6 ? css('--bs-warning') : css('--bs-success'));
    });
  }

  function initDashboard(d) {
    if (!chartDefaults()) return;
    var h = document.getElementById('hourlyChart');
    if (h) {
      charts.hourly = new Chart(h, {
        type: 'bar',
        data: { labels: d.hourly.labels, datasets: [{ label: 'Bookings in this hour', data: d.hourly.values, backgroundColor: hourColors(d.hourly.values, d.cards.capacity), borderRadius: 6 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 }, suggestedMax: Math.max(d.cards.capacity, 1) } } },
      });
    }
    var z = document.getElementById('zoneChart');
    if (z) {
      charts.zone = new Chart(z, {
        type: 'doughnut',
        data: { labels: d.zones.labels, datasets: [{ data: d.zones.values, backgroundColor: ZONE_COLORS(), borderColor: css('--bs-body-bg') }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } },
      });
    }
  }

  function updateDashboard(d) {
    var set = function (id, v) { var n = document.getElementById(id); if (n) n.textContent = v; };
    set('stat-total', d.cards.totalSeats); set('stat-available', d.cards.availableNow); set('stat-occupied', d.cards.occupiedNow);
    set('stat-today', d.cards.todayBookings); set('stat-noshow', d.cards.noShowsToday);
    if (charts.hourly) {
      charts.hourly.data.labels = d.hourly.labels;
      charts.hourly.data.datasets[0].data = d.hourly.values;
      charts.hourly.data.datasets[0].backgroundColor = hourColors(d.hourly.values, d.cards.capacity);
      charts.hourly.update();
    }
    if (charts.zone) { charts.zone.data.labels = d.zones.labels; charts.zone.data.datasets[0].data = d.zones.values; charts.zone.update(); }
  }

  var statsEl = document.getElementById('stats-json');
  if (statsEl) {
    initDashboard(JSON.parse(statsEl.textContent));
    setInterval(async function () {
      if (document.hidden) return;
      var r = await api('GET', '/api/admin/stats');
      if (r.success) updateDashboard(r.data);
    }, 30000);
  }

  /* ---------- reports ---------- */
  var repEl = document.getElementById('report-json');
  if (repEl && chartDefaults()) {
    var rep = JSON.parse(repEl.textContent);
    var p = document.getElementById('peakChart');
    if (p) {
      var max = Math.max.apply(null, rep.peak.values.concat([1]));
      new Chart(p, {
        type: 'bar',
        data: { labels: rep.peak.labels, datasets: [{ label: 'Bookings', data: rep.peak.values, borderRadius: 6,
          backgroundColor: rep.peak.values.map(function (v) { return v >= max * 0.8 ? css('--bs-danger') : (v >= max * 0.5 ? css('--bs-warning') : css('--bs-success')); }) }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } },
      });
    }
    var zp = document.getElementById('zonePie');
    if (zp) {
      new Chart(zp, { type: 'doughnut', data: { labels: rep.zones.labels, datasets: [{ data: rep.zones.values, backgroundColor: ZONE_COLORS(), borderColor: css('--bs-body-bg') }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } } });
    }
  }

  /* ---------- layout manager ---------- */
  function modal(id) { var m = document.getElementById(id); return m ? bootstrap.Modal.getOrCreateInstance(m) : null; }

  document.querySelectorAll('[data-zone-edit]').forEach(function (b) {
    b.addEventListener('click', function () {
      var f = document.getElementById('zoneForm');
      f.action = b.dataset.action;
      f.classList.remove('was-validated');
      document.getElementById('zoneModalTitle').textContent = b.dataset.title || 'Zone';
      document.getElementById('zName').value = b.dataset.name || '';
      document.getElementById('zDesc').value = b.dataset.desc || '';
      document.getElementById('zQuiet').checked = b.dataset.quiet === '1';
      modal('zoneModal').show();
    });
  });

  document.querySelectorAll('[data-bulk]').forEach(function (b) {
    b.addEventListener('click', function () {
      var f = document.getElementById('bulkForm');
      f.action = '/admin/zones/' + b.dataset.zone + '/seats';
      document.getElementById('bulkTitle').textContent = 'Add seats to ' + b.dataset.name;
      modal('bulkModal').show();
    });
  });

  var seatStatus = document.getElementById('sStatus');
  function syncReason() {
    var show = seatStatus.value !== 'active';
    document.getElementById('sReasonBox').classList.toggle('d-none', !show);
    document.getElementById('sReason').required = show;
  }
  if (seatStatus) {
    seatStatus.addEventListener('change', syncReason);
    document.querySelectorAll('[data-seat-edit]').forEach(function (b) {
      b.addEventListener('click', function () {
        var f = document.getElementById('seatForm');
        f.action = '/admin/seats/' + b.dataset.id + '/update';
        f.classList.remove('was-validated');
        document.getElementById('seatDeleteForm').action = '/admin/seats/' + b.dataset.id + '/delete';
        document.getElementById('seatModalTitle').textContent = 'Seat ' + b.dataset.label;
        seatStatus.value = b.dataset.status;
        document.getElementById('sReason').value = b.dataset.reason || '';
        document.getElementById('sSocket').checked = b.dataset.socket === '1';
        document.getElementById('sWindow').checked = b.dataset.window === '1';
        document.getElementById('sQuiet').checked = b.dataset.quiet === '1';
        syncReason();
        modal('seatModal').show();
      });
    });
    document.getElementById('seatDeleteBtn').addEventListener('click', function () {
      document.getElementById('seatDeleteForm').requestSubmit();
    });
  }

  /* ---------- settings: slot rows ---------- */
  var rows = document.getElementById('slotRows');
  if (rows) {
    document.getElementById('addSlot').addEventListener('click', function () {
      var tpl = rows.querySelector('.slot-row');
      var row;
      if (tpl) { row = tpl.cloneNode(true); row.querySelectorAll('input').forEach(function (i) { i.value = ''; }); }
      else {
        row = document.createElement('div'); row.className = 'row g-2 mb-2 slot-row align-items-end';
        row.innerHTML = '<div class="col-12 col-md-5"><label class="form-label small mb-1">Name</label><input class="form-control" name="slot_name" maxlength="30"></div>' +
          '<div class="col-5 col-md-3"><label class="form-label small mb-1">Start</label><input type="time" class="form-control" name="slot_start"></div>' +
          '<div class="col-5 col-md-3"><label class="form-label small mb-1">End</label><input type="time" class="form-control" name="slot_end"></div>' +
          '<div class="col-2 col-md-1 d-grid"><button class="btn btn-outline-danger" type="button" data-remove-slot aria-label="Remove slot"><i class="bi bi-trash"></i></button></div>';
      }
      rows.append(row);
    });
    rows.addEventListener('click', function (e) {
      var b = e.target.closest('[data-remove-slot]');
      if (b) b.closest('.slot-row').remove();
    });
  }
})();
