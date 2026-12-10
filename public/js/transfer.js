// Bank transfer page (/t/:token): copy buttons, countdown, "I've paid" form, status polling.
(function () {
  var root = document.getElementById('bt');
  if (!root) return;
  var token = root.dataset.token;
  var status = root.dataset.status;
  var $ = function (id) {
    return document.getElementById(id);
  };
  var show = function (id, on) {
    var el = $(id);
    if (el) el.classList.toggle('hidden', !on);
  };

  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      var text = b.getAttribute('data-copy');
      var done = function () {
        b.textContent = 'Copied';
        setTimeout(function () {
          b.textContent = 'Copy';
        }, 1500);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, done);
      else done();
    });
  });

  var expires = root.dataset.expires ? new Date(root.dataset.expires) : null;
  function tick() {
    var el = $('bt-expiry');
    if (!el || !expires || status !== 'awaiting') {
      if (el) el.textContent = '';
      return;
    }
    var ms = expires.getTime() - Date.now();
    if (ms <= 0) {
      el.textContent = 'This request has expired.';
      return;
    }
    var h = Math.floor(ms / 3600000);
    var m = Math.floor((ms % 3600000) / 60000);
    el.textContent = 'Please pay within ' + (h ? h + ' h ' : '') + m + ' min.';
  }
  tick();
  setInterval(tick, 30000);

  function apply(s) {
    status = s.status;
    show('bt-done', s.status === 'confirmed');
    show('bt-rejected', s.status === 'rejected');
    show('bt-expired', s.status === 'expired');
    show('bt-pay', s.status === 'awaiting' || s.status === 'claimed');
    show('bt-form', s.status === 'awaiting');
    show('bt-claimed', s.status === 'claimed');
    if (s.status === 'rejected' && s.rejectReason && $('bt-reason'))
      $('bt-reason').textContent = ': ' + s.rejectReason;
    if (s.status === 'confirmed' && s.returnUrl)
      setTimeout(function () {
        location.href = s.returnUrl + (s.returnUrl.indexOf('?') < 0 ? '?' : '&') + 'paid=1';
      }, 2500);
  }

  function poll() {
    if (status !== 'awaiting' && status !== 'claimed') return;
    fetch('/t/' + token + '/status', { headers: { accept: 'application/json' } })
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (s) {
        if (s) apply(s);
      })
      .catch(function () {})
      .then(function () {
        setTimeout(poll, status === 'claimed' ? 10000 : 6000);
      });
  }
  if (status === 'awaiting' || status === 'claimed') setTimeout(poll, 5000);

  var sim = $('bt-sim');
  if (sim)
    sim.addEventListener('click', function () {
      sim.disabled = true;
      fetch('/t/' + token + '/simulate', { method: 'POST' })
        .then(function (r) {
          return r.json();
        })
        .then(apply)
        .catch(function () {
          sim.disabled = false;
        });
    });

  var form = $('bt-form');
  if (!form) return;
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file) return resolve(null);
      if (file.size > 5 * 1024 * 1024) return reject(new Error('The receipt must be under 5 MB.'));
      var fr = new FileReader();
      fr.onload = function () {
        resolve({ filename: file.name, data: String(fr.result) });
      };
      fr.onerror = function () {
        reject(new Error('Couldn’t read that file.'));
      };
      fr.readAsDataURL(file);
    });
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('bt-err');
    var btn = $('bt-submit');
    err.classList.add('hidden');
    var name = form.senderName.value.trim();
    if (name.length < 2) {
      err.textContent = 'Please enter the name on the account you paid from.';
      err.classList.remove('hidden');
      form.senderName.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Sending…';
    readFile(form.receipt.files[0])
      .then(function (receipt) {
        return fetch('/t/' + token + '/claim', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            senderName: name,
            senderBank: form.senderBank.value.trim(),
            note: form.note.value.trim(),
            receipt: receipt,
          }),
        });
      })
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error((j.error && j.error.message) || 'Something went wrong.');
          return j;
        });
      })
      .then(function (s) {
        apply(s);
        setTimeout(poll, 8000);
      })
      .catch(function (x) {
        err.textContent = x.message;
        err.classList.remove('hidden');
        btn.disabled = false;
        btn.textContent = 'I’ve sent the money';
      });
  });
})();
