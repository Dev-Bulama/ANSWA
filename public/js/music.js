// Song preview page (/m/:token): count a play once per page view.
(function () {
  var audio = document.getElementById('mu-audio');
  if (!audio) return;
  var counted = false;
  audio.addEventListener('play', function () {
    if (counted) return;
    counted = true;
    try {
      fetch(audio.getAttribute('data-play'), { method: 'POST', keepalive: true });
    } catch (e) {
      /* counting is best effort */
    }
  });
})();
