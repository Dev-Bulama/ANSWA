// Quote/invoice page (D-179): signature pad, accept / sign / decline.
(function () {
  var root = document.getElementById('doc');
  var form = document.getElementById('doc-form');
  if (!root || !form) return;
  var token = root.getAttribute('data-token');
  var pad = document.getElementById('doc-pad');
  var ctx = pad.getContext('2d');
  var drawn = false;
  var down = false;
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#111827';
  function at(e) {
    var r = pad.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * pad.width) / r.width,
      y: ((e.clientY - r.top) * pad.height) / r.height,
    };
  }
  pad.addEventListener('pointerdown', function (e) {
    down = true;
    pad.setPointerCapture(e.pointerId);
    var p = at(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  });
  pad.addEventListener('pointermove', function (e) {
    if (!down) return;
    var p = at(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    drawn = true;
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) {
    pad.addEventListener(t, function () {
      down = false;
    });
  });
  document.getElementById('doc-clear').addEventListener('click', function () {
    ctx.clearRect(0, 0, pad.width, pad.height);
    drawn = false;
  });
  var err = document.getElementById('doc-err');
  function fail(msg) {
    err.textContent = msg;
    err.classList.remove('hidden');
  }
  function post(path, body) {
    return fetch('/d/' + encodeURIComponent(token) + '/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error((j.error && j.error.message) || 'Something went wrong');
        return j;
      });
    });
  }
  function done(msg) {
    var box = document.getElementById('doc-done');
    box.textContent = msg;
    box.classList.remove('hidden');
    document.getElementById('doc-sign').classList.add('hidden');
    setTimeout(function () {
      location.reload();
    }, 1500);
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    err.classList.add('hidden');
    var action = form.getAttribute('data-action');
    var name = document.getElementById('doc-name').value.trim();
    if (name.length < 2) return fail('Type your full name.');
    if (!document.getElementById('doc-agree').checked) return fail('Tick the box to agree.');
    if (action === 'sign' && !drawn) return fail('Draw your signature in the box.');
    var body = { name: name, agree: true };
    if (drawn) body.signature = pad.toDataURL('image/png');
    var btn = document.getElementById('doc-submit');
    btn.disabled = true;
    post(action, body)
      .then(function () {
        done(action === 'accept' ? 'Thank you! The quote is accepted.' : 'Thank you! Signed.');
      })
      .catch(function (x) {
        btn.disabled = false;
        fail(x.message);
      });
  });
  var decline = document.getElementById('doc-decline');
  if (decline)
    decline.addEventListener('click', function () {
      var reason = window.prompt('Tell us why (optional):') || '';
      post('decline', { reason: reason })
        .then(function () {
          done('Thanks for letting us know.');
        })
        .catch(function (x) {
          fail(x.message);
        });
    });
})();
