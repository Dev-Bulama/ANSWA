// Marketing site: cookie notice (essential cookies only; preference kept locally).
(function () {
  var banner = document.getElementById('cookie-banner');
  if (!banner) return;
  var stored;
  try {
    stored = localStorage.getItem('cookie-consent');
  } catch (e) {
    stored = null;
  }
  if (!stored) banner.classList.remove('hidden');
  banner.addEventListener('click', function (e) {
    var choice = e.target && e.target.getAttribute('data-cookie');
    if (!choice) return;
    try {
      localStorage.setItem('cookie-consent', choice + ':' + new Date().toISOString());
    } catch (err) {
      /* private mode */
    }
    banner.classList.add('hidden');
  });
})();

// Homepage live demo: buttons with data-open-chat open the demo assistant.
document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('[data-open-chat]');
  if (btn && window.ChatWidget) {
    e.preventDefault();
    window.ChatWidget.open();
  }
});
