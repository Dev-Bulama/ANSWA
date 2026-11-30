// Manage booking: pick a new time, confirm cancellation.
(function () {
  var cfg = JSON.parse(document.getElementById('cfg').textContent);
  var $ = function (id) {
    return document.getElementById(id);
  };
  var cancel = $('cancelForm');
  if (cancel)
    cancel.addEventListener('submit', function (e) {
      if (!confirm('Cancel this booking?')) e.preventDefault();
    });
  if (!$('move')) return;
  var days = [];
  var day = null;
  var start = null;
  fetch(
    '/book/' +
      cfg.slug +
      '/api/slots?service=' +
      cfg.service +
      '&from=' +
      cfg.today +
      '&exclude=' +
      cfg.token,
  )
    .then(function (r) {
      return r.json();
    })
    .then(function (r) {
      days = r.days || [];
      day = (
        days.find(function (d) {
          return d.slots.length;
        }) ||
        days[0] ||
        {}
      ).date;
      render();
    });
  function render() {
    $('days').innerHTML = days
      .map(function (d) {
        return (
          '<button type="button" data-day="' +
          d.date +
          '" aria-pressed="' +
          (d.date === day) +
          '"' +
          (d.slots.length ? '' : ' disabled') +
          '>' +
          d.label +
          '</button>'
        );
      })
      .join('');
    var d = days.find(function (x) {
      return x.date === day;
    });
    $('slots').innerHTML =
      d && d.slots.length
        ? d.slots
            .map(function (s) {
              return (
                '<button type="button" data-start="' +
                s.start +
                '" aria-pressed="' +
                (s.start === start) +
                '">' +
                s.label +
                '</button>'
              );
            })
            .join('')
        : '<p class="muted">No free times on this day.</p>';
    $('moveBtn').classList.toggle('hidden', !start);
  }
  document.addEventListener('click', function (e) {
    var d = e.target.closest('[data-day]');
    if (d) {
      day = d.dataset.day;
      start = null;
      return render();
    }
    var t = e.target.closest('[data-start]');
    if (t) {
      start = t.dataset.start;
      render();
    }
  });
  $('moveBtn').addEventListener('click', function () {
    $('moveBtn').disabled = true;
    fetch('/b/' + cfg.token + '/reschedule', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ start: start }),
    })
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw j.error;
          return j;
        });
      })
      .then(function (r) {
        location.href = r.redirect;
      })
      .catch(function (err) {
        $('moveBtn').disabled = false;
        $('moveErr').textContent = (err && err.message) || 'Something went wrong';
        $('moveErr').classList.remove('hidden');
      });
  });
})();
