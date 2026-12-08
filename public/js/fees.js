// Fee pages: screenshot preview and upper-casing the UTR.
(function () {
  'use strict';
  document.querySelectorAll('input[type=file][data-preview]').forEach(function (inp) {
    inp.addEventListener('change', function () {
      var img = document.querySelector(inp.dataset.preview);
      var f = inp.files && inp.files[0];
      if (!img) return;
      if (f && f.type.indexOf('image/') === 0) {
        if (f.size > 2 * 1024 * 1024) { toast('That image is larger than 2 MB.', 'warning'); inp.value = ''; img.classList.add('d-none'); return; }
        img.src = URL.createObjectURL(f); img.classList.remove('d-none');
      } else { img.classList.add('d-none'); }
    });
  });
  var utr = document.getElementById('utr');
  if (utr) utr.addEventListener('input', function () { utr.value = utr.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
})();
