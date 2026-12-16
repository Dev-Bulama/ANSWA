// Order page: reload a few times while the gateway confirms a payment, or while an airtime/data/token
// line is still being sent. `data-max` and `data-every` (ms) on the script tag tune it (D-159).
(function () {
  var me = document.currentScript;
  var max = Number((me && me.getAttribute('data-max')) || 5);
  var every = Number((me && me.getAttribute('data-every')) || 2500);
  var key = 'reloads:' + location.pathname;
  var n;
  try {
    n = Number(sessionStorage.getItem(key) || 0);
  } catch (e) {
    n = 0;
  }
  if (n >= max) {
    try {
      sessionStorage.removeItem(key);
    } catch (e) {
      /* ignore */
    }
    return;
  }
  try {
    sessionStorage.setItem(key, String(n + 1));
  } catch (e) {
    /* ignore */
  }
  setTimeout(function () {
    location.reload();
  }, every);
})();
