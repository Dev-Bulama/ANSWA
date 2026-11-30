// Order page right after payment: check again a few times while the gateway confirms.
(function () {
  var n = Number(sessionStorage.getItem('reloads') || 0);
  if (n < 5) {
    sessionStorage.setItem('reloads', String(n + 1));
    setTimeout(function () {
      location.reload();
    }, 2500);
  } else sessionStorage.removeItem('reloads');
})();
