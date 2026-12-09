// Hosted shop: cart lives on the server, its token in this browser.
(function () {
  var cfg = JSON.parse(document.getElementById('cfg').textContent);
  var KEY = 'shop.cart.' + cfg.slug;
  var token = null;
  try {
    token = localStorage.getItem(KEY);
  } catch (e) {
    /* storage blocked: cart lasts for this page only */
  }
  var base = '/s/' + cfg.slug + '/api/cart';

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
  function ensure() {
    if (token) return Promise.resolve(token);
    return req('POST', base).then(function (c) {
      token = c.token;
      try {
        localStorage.setItem(KEY, token);
      } catch (e) {
        /* storage blocked: cart lasts for this page only */
      }
      return token;
    });
  }
  function show(c) {
    var bar = document.getElementById('cartbar');
    if (!c || !c.count) {
      bar.classList.remove('on');
      return;
    }
    bar.classList.add('on');
    document.getElementById('cartcount').textContent =
      c.count + (c.count === 1 ? ' item' : ' items');
    document.getElementById('carttotal').textContent = c.labels.subtotal;
    document.getElementById('checkout').href = '/s/' + cfg.slug + '/checkout/' + c.token;
  }
  if (token)
    req('GET', base + '/' + token)
      .then(function (c) {
        if (c.status !== 'open') {
          token = null;
          try {
            localStorage.removeItem(KEY);
          } catch (e) {
            /* storage blocked: cart lasts for this page only */
          }
        } else show(c);
      })
      .catch(function () {
        token = null;
      });

  // Tokens, airtime, data (D-110): each purchase is its own line with the meter/phone and amount.
  document.addEventListener('submit', function (e) {
    var f = e.target.closest('[data-ubuy]');
    if (!f) return;
    e.preventDefault();
    var btn = f.querySelector('button');
    var err = f.querySelector('.err');
    var sel = f.querySelector('[data-variants]');
    var amount = f.querySelector('[name=amount]');
    var meter = f.querySelector('[name=meterType]');
    err.textContent = '';
    btn.disabled = true;
    ensure()
      .then(function (t) {
        return req('POST', base + '/' + t + '/items', {
          productId: f.dataset.ubuy,
          variantId: sel ? sel.value : null,
          qty: 1,
          inputs: {
            account: f.querySelector('[name=account]').value,
            meterType: meter ? meter.value : null,
            amount: amount ? Math.round(Number(amount.value.replace(/[^\d.]/g, '')) * 100) : null,
          },
        });
      })
      .then(function (c) {
        show(c);
        f.reset();
        btn.textContent = 'Added ✓';
        setTimeout(function () {
          btn.textContent = 'Buy';
        }, 1200);
      })
      .catch(function (x) {
        var fields = (x.details && x.details.fields) || {};
        err.textContent = fields.account || fields.amount || fields.meterType || x.message;
      })
      .then(function () {
        btn.disabled = false;
      });
  });

  document.addEventListener('click', function (e) {
    var add = e.target.closest('[data-add]');
    if (add) {
      var card = add.closest('.prod');
      var sel = card.querySelector('[data-variants]');
      add.disabled = true;
      ensure()
        .then(function (t) {
          return req('POST', base + '/' + t + '/items', {
            productId: add.dataset.add,
            variantId: sel ? sel.value : null,
            qty: 1,
            add: true,
          });
        })
        .then(function (c) {
          show(c);
          add.textContent = 'Added ✓';
          setTimeout(function () {
            add.textContent = 'Add';
          }, 1200);
        })
        .catch(function (err) {
          alert(err.message);
        })
        .then(function () {
          add.disabled = false;
        });
    }
    var cat = e.target.closest('[data-cat]');
    if (cat && cat.tagName === 'BUTTON') {
      document.querySelectorAll('.cats button').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b === cat));
        b.className = 'btn sm' + (b === cat ? '' : ' ghost');
      });
      document.querySelectorAll('#products .prod').forEach(function (p) {
        p.classList.toggle('hidden', !!cat.dataset.cat && p.dataset.cat !== cat.dataset.cat);
      });
    }
  });
})();
