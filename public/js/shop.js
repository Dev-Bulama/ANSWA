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
  // D-221: a table QR link (?table=5) is remembered for this visit and carried to checkout.
  var TKEY = 'shop.table.' + cfg.slug;
  var table = cfg.table || null;
  try {
    if (table) sessionStorage.setItem(TKEY, table);
    else table = sessionStorage.getItem(TKEY);
  } catch (e) {
    /* storage blocked */
  }
  function checkoutUrl(t) {
    return (
      '/s/' + cfg.slug + '/checkout/' + t + (table ? '?table=' + encodeURIComponent(table) : '')
    );
  }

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
    var badge = document.getElementById('hdrcount');
    var hdr = document.getElementById('hdrcart');
    var n = c && c.count ? c.count : 0;
    if (badge) {
      badge.textContent = String(n);
      badge.classList.toggle('hidden', !n);
    }
    if (hdr) {
      hdr.setAttribute('aria-label', 'Cart, ' + n + (n === 1 ? ' item' : ' items'));
      hdr.href = n ? checkoutUrl(c.token) : '#';
    }
    if (!n) {
      bar.classList.remove('on');
      return;
    }
    bar.classList.add('on');
    document.getElementById('cartcount').textContent =
      c.count + (c.count === 1 ? ' item' : ' items');
    document.getElementById('carttotal').textContent = c.labels.subtotal;
    document.getElementById('checkout').href = checkoutUrl(c.token);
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
    // Header menu and category tiles: filter in place on the store page; elsewhere they're plain links.
    var cat = e.target.closest('a[data-cat]');
    if (cat && grid) {
      e.preventDefault();
      pickCat(cat.dataset.cat);
      var all = document.getElementById('all');
      if (all && cat.closest('.mk-tile, .mk-nav')) all.scrollIntoView({ block: 'start' });
      try {
        history.replaceState(
          null,
          '',
          cat.dataset.cat ? '?cat=' + cat.dataset.cat : location.pathname,
        );
      } catch (x) {
        /* old browsers: the filter still works */
      }
    }
    var thumb = e.target.closest('[data-thumb]');
    var main = document.getElementById('mainimg');
    if (thumb && main) {
      main.src = thumb.dataset.thumb;
      document.querySelectorAll('[data-thumb]').forEach(function (t) {
        t.setAttribute('aria-pressed', String(t === thumb));
      });
    }
    if (!add && !ask && !share && !copy && !cat && !thumb) {
      var help = e.target.closest('[data-chat]');
      if (help && window.ChatWidget && window.ChatWidget.open) {
        e.preventDefault();
        window.ChatWidget.open();
      }
    }
  });

  var grid = document.getElementById('products');
  var current = '';
  function pickCat(id) {
    current = id || '';
    document.querySelectorAll('.mk-nav a[data-cat]').forEach(function (a) {
      a.setAttribute('aria-current', String(a.dataset.cat === current));
    });
    filter();
  }

  // Category + search together; the search filters as you type (the form still works without JS).
  function filter() {
    var c = current;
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
    // While filtering, the deals/new/category rows step aside so the results come first.
    var narrowed = Boolean(c || words.length);
    document.querySelectorAll('[data-rail]').forEach(function (r) {
      r.classList.toggle('hidden', narrowed);
    });
    var count = document.getElementById('shown');
    if (count) count.textContent = shown + (shown === 1 ? ' item' : ' items');
  }

  // Sort: price, newest, rating; "Recommended" puts things in stock first, then the server's order.
  var sorter = document.querySelector('[data-sort]');
  if (grid) {
    Array.prototype.forEach.call(grid.children, function (el, i) {
      el.dataset.i = String(i);
    });
  }
  if (sorter && grid)
    sorter.addEventListener('change', function () {
      var how = sorter.value;
      var num = function (el, k) {
        return Number(el.dataset[k] || 0);
      };
      var items = Array.prototype.slice.call(grid.children);
      items.sort(function (a, b) {
        if (how === 'low') return (num(a, 'price') || 1e15) - (num(b, 'price') || 1e15);
        if (how === 'high') return num(b, 'price') - num(a, 'price');
        if (how === 'new') return num(b, 'new') - num(a, 'new');
        if (how === 'rated') return num(b, 'rating') - num(a, 'rating');
        return num(b, 'stock') - num(a, 'stock') || num(a, 'i') - num(b, 'i');
      });
      items.forEach(function (el) {
        grid.appendChild(el);
      });
    });
  var searchBox = document.querySelector('[data-search]');
  if (searchBox && grid) searchBox.addEventListener('input', filter);
  var startCat = new URLSearchParams(location.search).get('cat');
  if (startCat && grid) pickCat(startCat);
  document.querySelectorAll('[data-share]').forEach(function (b) {
    if (navigator.share) b.classList.remove('hidden');
  });
})();
