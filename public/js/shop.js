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
            add.textContent = 'Add to cart';
          }, 1200);
        })
        .catch(function (err) {
          alert(err.message);
        })
        .then(function () {
          add.disabled = false;
        });
    }
    // "Ask about this" (D-199): the store's own chat when there's no WhatsApp number to open.
    var ask = e.target.closest('[data-ask]');
    if (ask && window.ChatWidget && ask.href.indexOf('https://wa.me/') !== 0) {
      e.preventDefault();
      window.ChatWidget.send(ask.dataset.ask);
    }
    var share = e.target.closest('[data-share]');
    if (share && navigator.share) {
      navigator
        .share({ title: share.dataset.title, url: share.dataset.share })
        .catch(function () {});
    }
    var copy = e.target.closest('[data-copy]');
    if (copy) {
      var done = function () {
        copy.textContent = 'Link copied ✓';
        setTimeout(function () {
          copy.textContent = 'Copy link';
        }, 1500);
      };
      if (navigator.clipboard) navigator.clipboard.writeText(copy.dataset.copy).then(done, done);
      else window.prompt('Copy this link', copy.dataset.copy);
    }
    var cat = e.target.closest('[data-cat]');
    if (cat && cat.tagName === 'BUTTON') {
      document.querySelectorAll('.cats button').forEach(function (b) {
        b.setAttribute('aria-pressed', String(b === cat));
        b.className = 'btn sm' + (b === cat ? '' : ' ghost');
      });
      filter();
    }
  });

  // Category + search together; the search filters as you type (the form still works without JS).
  function filter() {
    var on = document.querySelector('.cats [aria-pressed="true"]');
    var c = on ? on.dataset.cat : '';
    var box = document.querySelector('[data-search]');
    var words = box ? box.value.toLowerCase().split(/\s+/).filter(Boolean) : [];
    var shown = 0;
    document.querySelectorAll('#products .prod').forEach(function (p) {
      var text = p.dataset.text || '';
      var ok =
        (!c || p.dataset.cat === c) &&
        words.every(function (w) {
          return text.indexOf(w) >= 0;
        });
      p.classList.toggle('hidden', !ok);
      if (ok) shown++;
    });
    var none = document.getElementById('nomatch');
    if (none)
      none.classList.toggle('hidden', shown > 0 || !document.querySelector('#products .prod'));
  }
  var searchBox = document.querySelector('[data-search]');
  if (searchBox) searchBox.addEventListener('input', filter);
  document.querySelectorAll('[data-share]').forEach(function (b) {
    if (navigator.share) b.classList.remove('hidden');
  });
})();
