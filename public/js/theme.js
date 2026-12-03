// Runs in <head> so the saved theme is applied before the page paints (no flash).
(function () {
  try {
    var t = localStorage.getItem('theme') || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-bs-theme', t);
  } catch (e) { /* storage blocked: stay on light */ }
})();
