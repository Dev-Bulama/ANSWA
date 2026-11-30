// Booking page: service → day → time → details → confirm (or pay the deposit).
(function () {
  var cfg = JSON.parse(document.getElementById('cfg').textContent);
  var $ = function (id) {
    return document.getElementById(id);
  };
  var state = { service: null, staff: '', from: cfg.today, start: null, label: '' };
  function req(method, url, body) {
    return fetch(url, {
      method: method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw j.error || { message: 'Something went wrong' };
        return j;
      });
    });
  }
  function pick(svcId) {
    state.service = cfg.services.find(function (s) {
      return s.id === svcId;
    });
    document.querySelectorAll('[data-service]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.dataset.service === svcId));
    });
    var staffSel = $('staff');
    staffSel.innerHTML =
      '<option value="">Anyone available</option>' +
      state.service.staff
        .map(function (m) {
          return '<option value="' + m.id + '">' + m.name.replace(/</g, '&lt;') + '</option>';
        })
        .join('');
    $('staffWrap').classList.toggle('hidden', state.service.staff.length < 2);
    state.staff = '';
    state.start = null;
    $('step2').classList.remove('hidden');
    $('step3').classList.add('hidden');
    load();
    $('step2').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  var days = [];
  var day = null;
  function load() {
    $('slots').innerHTML = '<p class="muted">Loading times…</p>';
    req(
      'GET',
      '/book/' +
        cfg.slug +
        '/api/slots?service=' +
        state.service.id +
        '&from=' +
        state.from +
        (state.staff ? '&staff=' + state.staff : ''),
    ).then(function (r) {
      days = r.days;
      day = (
        days.find(function (d) {
          return d.slots.length;
        }) ||
        days[0] ||
        {}
      ).date;
      $('prev').disabled = state.from <= cfg.today;
      renderDays();
    });
  }
  function renderDays() {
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
          '<br><span class="muted small">' +
          (d.slots.length ? d.slots.length + ' times' : 'Full') +
          '</span></button>'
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
                '" data-label="' +
                d.label +
                ', ' +
                s.label +
                '" aria-pressed="' +
                (s.start === state.start) +
                '">' +
                s.label +
                '</button>'
              );
            })
            .join('')
        : '<p class="muted">No free times this week. Try “Later”.</p>';
  }
  document.addEventListener('click', function (e) {
    var s = e.target.closest('[data-service]');
    if (s) return pick(s.dataset.service);
    var d = e.target.closest('[data-day]');
    if (d) {
      day = d.dataset.day;
      return renderDays();
    }
    var t = e.target.closest('[data-start]');
    if (t) {
      state.start = t.dataset.start;
      state.label = t.dataset.label;
      renderDays();
      $('summary').textContent =
        state.service.name +
        ' · ' +
        state.label +
        (state.service.depositLabel
          ? ' · ' + state.service.depositLabel + ' deposit to confirm'
          : '');
      $('step3').classList.remove('hidden');
      $('step3').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  $('staff').addEventListener('change', function () {
    state.staff = this.value;
    load();
  });
  $('next').addEventListener('click', function () {
    state.from = days.length ? addDays(days[days.length - 1].date, 1) : state.from;
    load();
  });
  $('prev').addEventListener('click', function () {
    state.from = addDays(state.from, -7) < cfg.today ? cfg.today : addDays(state.from, -7);
    load();
  });
  function addDays(dt, n) {
    var d = new Date(dt + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  $('step3').addEventListener('submit', function (e) {
    e.preventDefault();
    document.querySelectorAll('[data-err]').forEach(function (el) {
      el.textContent = '';
    });
    $('formErr').classList.add('hidden');
    $('confirm').disabled = true;
    req('POST', '/book/' + cfg.slug + '/api/book', {
      serviceId: state.service.id,
      staffId: state.staff || null,
      start: state.start,
      name: $('name').value,
      phone: $('phone').value,
      email: $('email').value,
      notes: $('notes').value,
    })
      .then(function (r) {
        location.href = r.redirect;
      })
      .catch(function (err) {
        $('confirm').disabled = false;
        var fields = (err.details && err.details.fields) || {};
        Object.keys(fields).forEach(function (k) {
          var el = document.querySelector('[data-err="' + k + '"]');
          if (el) el.textContent = fields[k];
        });
        if (!Object.keys(fields).length) {
          $('formErr').textContent = err.message;
          $('formErr').classList.remove('hidden');
        }
        if (err.code === 'SLOT_TAKEN') {
          state.start = null;
          load();
        }
      });
  });
  var pre =
    cfg.preselect.service &&
    cfg.services.find(function (s) {
      return s.slug === cfg.preselect.service || s.id === cfg.preselect.service;
    });
  if (pre) {
    if (cfg.preselect.date && cfg.preselect.date >= cfg.today) state.from = cfg.preselect.date;
    pick(pre.id);
  } else if (cfg.services.length === 1) pick(cfg.services[0].id);
})();
