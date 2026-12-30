// Checkout: edit quantities, coupon, delivery/pickup, then place the order and go to payment.
(function () {
  var cfg = JSON.parse(document.getElementById('cfg').textContent);
  var base = '/s/' + cfg.slug + '/api/cart/' + cfg.token;
  var $ = function (id) {
    return document.getElementById(id);
  };
  var cart = null;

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
  function fulfilment() {
    var c = document.querySelector('input[name=fulfilment]:checked');
    return c ? c.value : 'pickup';
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function render(c) {
    cart = c;
    if (!c.lines.length) {
      $('lines').innerHTML =
        '<p class="muted">Your cart is empty. <a href="/s/' +
        cfg.slug +
        '">Back to the shop</a></p>';
      $('pay').disabled = true;
      $('sums').innerHTML = '';
      return;
    }
    $('lines').innerHTML = c.lines
      .map(function (l, i) {
        return (
          '<div class="line"><span class="name">' +
          esc(l.name) +
          '<br><span class="muted small">' +
          esc(
            l.utility
              ? l.feeLabel
                ? 'includes ' + l.feeLabel + ' service charge'
                : ''
              : l.unitLabel,
          ) +
          '</span></span>' +
          (l.key
            ? '<button type="button" class="btn ghost sm" aria-label="Remove ' +
              esc(l.name) +
              '" data-q="' +
              i +
              '" data-d="-1">Remove</button>'
            : '<span class="qty"><button type="button" aria-label="Fewer ' +
              esc(l.name) +
              '" data-q="' +
              i +
              '" data-d="-1">−</button><span>' +
              l.qty +
              '</span><button type="button" aria-label="More ' +
              esc(l.name) +
              '" data-q="' +
              i +
              '" data-d="1">+</button></span>') +
          '<span class="amt">' +
          esc(l.totalLabel) +
          '</span></div>'
        );
      })
      .join('');
    var rows = [
      '<div class="sum"><span>Subtotal</span><span>' + esc(c.labels.subtotal) + '</span></div>',
    ];
    if (c.discount)
      rows.push(
        '<div class="sum"><span>Discount (' +
          esc(c.couponCode) +
          ')</span><span>−' +
          esc(c.labels.discount) +
          '</span></div>',
      );
    if (c.needsDelivery && fulfilment() === 'delivery')
      rows.push(
        '<div class="sum"><span>Delivery</span><span>' +
          (c.zone || !document.getElementById('zone')
            ? esc(c.labels.deliveryFee)
            : 'Choose an area') +
          '</span></div>',
      );
    rows.push(
      '<div class="sum total"><span>Total</span><span>' + esc(c.labels.total) + '</span></div>',
    );
    $('sums').innerHTML =
      rows.join('') +
      c.warnings
        .concat(c.minOrderError ? [c.minOrderError] : [])
        .map(function (w) {
          return '<p class="err">' + esc(w) + '</p>';
        })
        .join('');
    $('fulfil').classList.toggle('hidden', !c.needsDelivery);
    // Tokens and airtime are paid online before they're sent.
    if ($('pod')) {
      $('pod').parentNode.classList.toggle('hidden', !!c.hasUtility);
      if (c.hasUtility) $('pod').checked = false;
    }
    $('pay').disabled = !!(c.warnings.length || c.minOrderError);
    $('pay').textContent = $('pod') && $('pod').checked ? 'Place order' : 'Pay ' + c.labels.total;
    if (c.couponCode) $('coupon').value = c.couponCode;
  }
  function refresh() {
    var zone = $('zone') ? $('zone').value : '';
    return req('GET', base + '?fulfilment=' + fulfilment() + (zone ? '&zone=' + zone : '')).then(
      render,
    );
  }
  refresh();
  document.addEventListener('change', function (e) {
    if (e.target.name === 'fulfilment') {
      $('deliveryFields').classList.toggle('hidden', fulfilment() !== 'delivery');
      $('pickupInfo').classList.toggle('hidden', fulfilment() !== 'pickup');
      if ($('tableInfo')) $('tableInfo').classList.toggle('hidden', fulfilment() !== 'table');
      refresh();
    }
    if (e.target.id === 'zone' || e.target.id === 'pod') refresh();
  });
  $('lines').addEventListener('click', function (e) {
    var b = e.target.closest('[data-q]');
    if (!b) return;
    var l = cart.lines[+b.dataset.q];
    req('POST', base + '/items', {
      productId: l.productId,
      variantId: l.variantId,
      qty: l.key ? 0 : l.qty + +b.dataset.d,
      key: l.key || null,
    })
      .then(refresh)
      .catch(function (err) {
        alert(err.message);
      });
  });
  $('applyCoupon').addEventListener('click', function () {
    $('couponErr').textContent = '';
    req('POST', base + '/coupon', { code: $('coupon').value.trim() })
      .then(refresh)
      .catch(function (err) {
        $('couponErr').textContent = err.message;
      });
  });
  $('pay').addEventListener('click', function () {
    document.querySelectorAll('[data-err]').forEach(function (el) {
      el.textContent = '';
    });
    $('formErr').classList.add('hidden');
    $('pay').disabled = true;
    var body = {
      name: $('name').value,
      phone: $('phone').value,
      email: $('email').value,
      fulfilment: fulfilment(),
      table: cfg.table || null,
      zoneId: $('zone') ? $('zone').value || null : null,
      address: $('address') ? $('address').value : null,
      note: $('note').value,
      payOnDelivery: !!($('pod') && $('pod').checked),
      payWith:
        (document.querySelector('input[name="payWith"]:checked') || { value: 'checkout' }).value ===
        'transfer'
          ? 'transfer'
          : 'checkout',
    };
    req('POST', base + '/checkout', body)
      .then(function (r) {
        location.href = r.redirect;
      })
      .catch(function (err) {
        $('pay').disabled = false;
        var fields = (err.details && err.details.fields) || {};
        Object.keys(fields).forEach(function (k) {
          var el = document.querySelector('[data-err="' + k + '"]');
          if (el) el.textContent = fields[k];
        });
        if (!Object.keys(fields).length) {
          $('formErr').textContent = err.message;
          $('formErr').classList.remove('hidden');
        }
      });
  });
})();
