// Upvote buttons on answers.
(function () {
  'use strict';
  document.querySelectorAll('[data-vote]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var r = await api('POST', '/api/doubts/answers/' + btn.dataset.vote + '/vote');
      if (!r.success) { toast(r.message, 'warning'); return; }
      btn.querySelector('[data-vote-count]').textContent = r.data.votes;
      btn.classList.toggle('btn-primary', r.data.voted);
      btn.classList.toggle('btn-outline-primary', !r.data.voted);
    });
  });
})();
