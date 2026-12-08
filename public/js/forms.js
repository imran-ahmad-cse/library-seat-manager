// Small form helpers used by several admin pages (no inline scripts allowed by the CSP).
(function () {
  'use strict';
  // notice audience: show only the relevant extra field
  var aud = document.querySelector('[data-aud-select]');
  if (aud) {
    var syncAud = function () { document.querySelectorAll('[data-aud]').forEach(function (el) { el.classList.toggle('d-none', el.dataset.aud !== aud.value); }); };
    aud.addEventListener('change', syncAud); syncAud();
  }
  // holiday type: show special-hours fields
  var ht = document.querySelector('[data-holiday-type]');
  if (ht) {
    var syncH = function () { document.querySelectorAll('[data-special]').forEach(function (el) { el.classList.toggle('d-none', ht.value !== 'special'); }); };
    ht.addEventListener('change', syncH); syncH();
  }
  // radio "mark all" buttons: <button data-mark-all="present" data-target="#form">
  document.querySelectorAll('[data-mark-all]').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('input[type=radio][value="' + b.dataset.markAll + '"]').forEach(function (r) { r.checked = true; });
    });
  });
  // generic "show/hide when select equals value": <div data-show-if="#id" data-show-value="x">
  document.querySelectorAll('[data-show-if]').forEach(function (el) {
    var src = document.querySelector(el.dataset.showIf);
    if (!src) return;
    var f = function () { el.classList.toggle('d-none', src.value !== el.dataset.showValue); };
    src.addEventListener('change', f); f();
  });
})();
