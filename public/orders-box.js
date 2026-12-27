/*
 * Orders box (D-208): shows a business's chat orders and customers on its own website.
 * Add once, wherever the site takes a chat script:
 *   <script src="https://APP/orders-box.js" data-key="ob_..." async></script>
 * Visitors see nothing. The owner opens the site with #orders at the end of the address, types the
 * access code, and from then on an "Orders" button shows in that browser only. Put an element with
 * id="orders-box" on a page to show the box right there instead. data-show="always" shows the
 * button to everyone who loads the page (for admin-only pages); the code is still needed.
 * Read-only. Plain DOM + textContent only (no innerHTML with data).
 */
(function () {
  'use strict';
  var me =
    document.currentScript || document.querySelector('script[src*="/orders-box.js"][data-key]');
  if (!me || window.__ordersBox) return;
  window.__ordersBox = true;
  var KEY = me.getAttribute('data-key') || '';
  if (!/^ob_[A-Za-z0-9_-]{16,36}$/.test(KEY)) return;
  var API = new URL(me.src).origin + '/api/orders-box/' + KEY;
  var STORE = 'ordersBox:' + KEY;
  var nonce = me.nonce || me.getAttribute('nonce') || '';
  var always = me.getAttribute('data-show') === 'always';

  function getToken() {
    try {
      return localStorage.getItem(STORE) || '';
    } catch (e) {
      return '';
    }
  }
  function setToken(t) {
    try {
      if (t) localStorage.setItem(STORE, t);
      else localStorage.removeItem(STORE);
    } catch (e) {
      /* private mode */
    }
  }

  function h(tag, cls, kids) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    [].concat(kids == null ? [] : kids).forEach(function (k) {
      if (k == null || k === false) return;
      el.appendChild(
        typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k,
      );
    });
    return el;
  }
  function btn(label, cls, onClick) {
    var b = h('button', cls || 'b', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function call(path, opts) {
    opts = opts || {};
    var headers = { 'content-type': 'application/json' };
    var t = getToken();
    if (t) headers['x-box-token'] = t;
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'omit',
    }).then(function (r) {
      if (opts.raw && r.ok) return r;
      return r
        .json()
        .catch(function () {
          return {};
        })
        .then(function (j) {
          if (!r.ok) {
            var err = new Error((j.error && j.error.message) || 'Something went wrong.');
            err.code = j.error && j.error.code;
            err.status = r.status;
            throw err;
          }
          return j;
        });
    });
  }

  var CSS =
    ':host{all:initial}*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
    '.tab{position:fixed;left:16px;bottom:16px;z-index:2147483000;background:#0f172a;color:#fff;border:0;border-radius:999px;padding:10px 16px;font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.25)}' +
    '.back{position:fixed;inset:0;z-index:2147483001;background:rgba(15,23,42,.45)}' +
    '.panel{position:fixed;top:0;left:0;bottom:0;width:min(980px,100vw);z-index:2147483002;background:#f8fafc;color:#0f172a;display:flex;flex-direction:column;box-shadow:0 0 40px rgba(0,0,0,.3)}' +
    '.inline .panel{position:static;width:auto;min-height:100vh;box-shadow:none}' +
    '.top{display:flex;align-items:center;gap:8px;padding:12px 16px;background:#fff;border-bottom:1px solid #e2e8f0}' +
    '.top h2{flex:1;margin:0;font-size:16px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.b{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:7px 12px;font-size:13px;cursor:pointer}' +
    '.b:hover{background:#f1f5f9}.p{background:#0f172a;color:#fff;border-color:#0f172a}.p:hover{background:#1e293b}' +
    '.body{flex:1;overflow:auto;padding:16px}' +
    '.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:14px}' +
    '.stat{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px}.stat b{display:block;font-size:18px}.stat span{font-size:12px;color:#64748b}' +
    '.tabs{display:flex;gap:6px;margin-bottom:12px}.tabs .on{background:#0f172a;color:#fff;border-color:#0f172a}' +
    '.bar{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}' +
    'input,select{border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;font-size:14px;background:#fff;color:#0f172a}' +
    '.bar input{flex:1;min-width:160px}' +
    '.row{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px;margin-bottom:8px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px}' +
    '.row .t{font-weight:600;min-width:0;overflow-wrap:anywhere}.row .m{font-size:12px;color:#64748b;overflow-wrap:anywhere}.row .r{text-align:right;font-weight:600;white-space:nowrap}' +
    '.items{grid-column:1/-1;margin:6px 0 0;padding:0;list-style:none;font-size:13px}.items li{padding:3px 0;border-top:1px dashed #e2e8f0;overflow-wrap:anywhere}' +
    '.code{font-family:ui-monospace,Menlo,Consolas,monospace;background:#f1f5f9;border-radius:4px;padding:1px 5px}' +
    '.pill{display:inline-block;font-size:11px;font-weight:600;border-radius:999px;padding:2px 8px;background:#e2e8f0;color:#334155;margin-left:6px}' +
    '.ok{background:#d1fae5;color:#065f46}.bad{background:#fee2e2;color:#991b1b}.wait{background:#fef3c7;color:#92400e}' +
    '.lock{max-width:360px;margin:12vh auto;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:24px;text-align:center}' +
    '.lock h3{margin:0 0 6px}.lock p{color:#64748b;font-size:14px;margin:0 0 14px}.lock input{width:100%;margin-bottom:10px;text-align:center;font-size:16px}.lock .p{width:100%;padding:10px}' +
    '.err{color:#b91c1c;font-size:13px;margin-top:8px}.muted{color:#64748b;font-size:13px;text-align:center;padding:20px}' +
    '@media (max-width:600px){.row{grid-template-columns:minmax(0,1fr)}.row .r{text-align:left}}';

  var host = document.createElement('div');
  var inlineEl =
    document.getElementById('orders-box') || document.querySelector('[data-orders-box]');
  var root = host.attachShadow({ mode: 'open' });
  var style = document.createElement('style');
  if (nonce) style.setAttribute('nonce', nonce);
  style.textContent = CSS;
  root.appendChild(style);
  var wrap = h('div', inlineEl ? 'inline' : '');
  root.appendChild(wrap);
  (inlineEl || document.body).appendChild(host);

  var state = {
    tab: 'orders',
    q: '',
    status: '',
    buyers: false,
    page: 1,
    business: '',
    timer: null,
  };
  var tabBtn = null;

  function showTab() {
    if (inlineEl || tabBtn) return;
    tabBtn = btn('Orders', 'tab', open);
    tabBtn.setAttribute('aria-label', 'Open orders');
    wrap.appendChild(tabBtn);
  }

  function close() {
    clearInterval(state.timer);
    var p = wrap.querySelector('.panel');
    var bk = wrap.querySelector('.back');
    if (p) p.remove();
    if (bk) bk.remove();
    if (getToken() || always) showTab();
  }

  function shell(titleText) {
    var old = wrap.querySelector('.panel');
    if (old) old.remove();
    if (!inlineEl && !wrap.querySelector('.back')) {
      var bk = h('div', 'back');
      bk.addEventListener('click', close);
      wrap.appendChild(bk);
    }
    var panel = h('div', 'panel');
    panel.setAttribute('role', inlineEl ? 'region' : 'dialog');
    panel.setAttribute('aria-label', 'Orders');
    var top = h('div', 'top', [h('h2', '', titleText)]);
    panel.appendChild(top);
    var body = h('div', 'body');
    panel.appendChild(body);
    wrap.appendChild(panel);
    return { top: top, body: body };
  }

  function lockScreen(message) {
    clearInterval(state.timer);
    var s = shell(state.business ? 'Orders · ' + state.business : 'Orders');
    if (!inlineEl) s.top.appendChild(btn('Close', 'b', close));
    var input = h('input');
    input.type = 'password';
    input.autocomplete = 'current-password';
    input.placeholder = 'Access code';
    input.setAttribute('aria-label', 'Access code');
    var err = h('div', 'err', message || '');
    var go = btn('Open', 'b p', submit);
    function submit() {
      if (!input.value) return;
      go.disabled = true;
      call('/unlock', { method: 'POST', body: { code: input.value } })
        .then(function (r) {
          setToken(r.token);
          showList();
        })
        .catch(function (e) {
          go.disabled = false;
          err.textContent = e.message;
        });
    }
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') submit();
    });
    s.body.appendChild(
      h('div', 'lock', [
        h('h3', '', 'Your orders'),
        h(
          'p',
          '',
          'Enter the access code from your dashboard (Integrations → Orders on your website).',
        ),
        input,
        go,
        err,
      ]),
    );
    setTimeout(function () {
      input.focus();
    }, 50);
  }

  function when(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return d.toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
  function deliveryPill(i) {
    if (!i.delivery) return null;
    var cls =
      i.deliveryState === 'delivered' ? 'ok' : i.deliveryState === 'failed' ? 'bad' : 'wait';
    return h('span', 'pill ' + cls, i.delivery);
  }
  function orderPill(o) {
    var cls =
      o.paymentStatus === 'paid'
        ? 'ok'
        : o.status === 'cancelled' || o.paymentStatus === 'failed'
          ? 'bad'
          : 'wait';
    return h('span', 'pill ' + cls, o.statusLabel);
  }

  function orderRow(o) {
    var who =
      [o.customer.name, o.customer.phone, o.customer.email].filter(Boolean).join(' · ') ||
      'Customer';
    var items = h(
      'ul',
      'items',
      o.items.map(function (i) {
        var u = i.utility;
        return h('li', '', [
          (i.qty > 1 ? i.qty + ' × ' : '') + i.name,
          u && u.plan ? ' (' + u.plan + ')' : '',
          u && u.account ? ' · ' + (u.accountLabel || 'For') + ' ' + u.account : '',
          u && u.token ? h('span', '', [' · Token: ', h('span', 'code', u.token)]) : null,
          u && u.units ? ' · ' + u.units + ' kWh' : '',
          ' · ' + i.total,
          deliveryPill(i),
        ]);
      }),
    );
    return h('div', 'row', [
      h('div', 't', ['#' + o.number + ' · ' + who]),
      h('div', 'r', o.total),
      h('div', 'm', [when(o.createdAt), o.channel ? ' · via ' + o.channel : '', orderPill(o)]),
      h('div', ''),
      items,
    ]);
  }

  function customerRow(c) {
    var contact = [c.phone, c.email, c.city].filter(Boolean).join(' · ');
    return h('div', 'row', [
      h('div', 't', c.name || c.phone || c.email || 'Customer'),
      h('div', 'r', c.spent),
      h('div', 'm', [
        contact,
        contact ? ' · ' : '',
        c.orders ? c.orders + (c.orders === 1 ? ' paid order' : ' paid orders') : 'No orders yet',
        c.lastOrderAt ? ' · last ' + when(c.lastOrderAt) : ' · first seen ' + when(c.firstSeenAt),
      ]),
    ]);
  }

  function failed(e, box) {
    if (e.status === 401) {
      setToken('');
      return lockScreen('Please enter your access code again.');
    }
    box.textContent = '';
    box.appendChild(h('div', 'muted', e.message));
  }

  function showList() {
    var s = shell(state.business ? 'Orders · ' + state.business : 'Orders');
    s.top.appendChild(
      btn('Refresh', 'b', function () {
        load(true);
      }),
    );
    s.top.appendChild(
      btn('Lock', 'b', function () {
        setToken('');
        if (tabBtn) {
          tabBtn.remove();
          tabBtn = null;
        }
        lockScreen();
      }),
    );
    if (!inlineEl) s.top.appendChild(btn('Close', 'b', close));

    var stats = h('div', 'stats');
    var tabs = h('div', 'tabs');
    var bar = h('div', 'bar');
    var list = h('div', '');
    var moreBox = h('div', '');
    s.body.appendChild(stats);
    s.body.appendChild(tabs);
    s.body.appendChild(bar);
    s.body.appendChild(list);
    s.body.appendChild(moreBox);

    function stat(value, label) {
      return h('div', 'stat', [h('b', '', value), h('span', '', label)]);
    }
    function summary() {
      call('/summary')
        .then(function (r) {
          state.business = r.business;
          s.top.querySelector('h2').textContent = 'Orders · ' + r.business;
          stats.textContent = '';
          stats.appendChild(stat(r.todaySales, 'Sales today'));
          stats.appendChild(stat(r.todayOrders, 'Paid orders today'));
          stats.appendChild(stat(r.orders, 'All orders'));
          stats.appendChild(stat(r.customers, 'Customers'));
        })
        .catch(function (e) {
          failed(e, list);
        });
    }

    function drawTabs() {
      tabs.textContent = '';
      [
        ['orders', 'Orders'],
        ['customers', 'Customers'],
      ].forEach(function (t) {
        tabs.appendChild(
          btn(t[1], 'b' + (state.tab === t[0] ? ' on' : ''), function () {
            state.tab = t[0];
            state.page = 1;
            drawTabs();
            drawBar();
            load(true);
          }),
        );
      });
    }

    var typing = null;
    function drawBar() {
      bar.textContent = '';
      var q = h('input');
      q.type = 'search';
      q.value = state.q;
      q.placeholder =
        state.tab === 'orders'
          ? 'Search name, phone or order number'
          : 'Search name, phone or email';
      q.setAttribute('aria-label', 'Search');
      q.addEventListener('input', function () {
        clearTimeout(typing);
        typing = setTimeout(function () {
          state.q = q.value.trim();
          load(true);
        }, 350);
      });
      bar.appendChild(q);
      var sel = h('select');
      sel.setAttribute('aria-label', 'Filter');
      var opts =
        state.tab === 'orders'
          ? [
              ['', 'All orders'],
              ['paid', 'Paid'],
              ['unpaid', 'Not paid'],
              ['completed', 'Completed'],
              ['cancelled', 'Cancelled'],
            ]
          : [
              ['0', 'Everyone'],
              ['1', 'Buyers only'],
            ];
      opts.forEach(function (o) {
        var op = h('option', '', o[1]);
        op.value = o[0];
        sel.appendChild(op);
      });
      sel.value = state.tab === 'orders' ? state.status : state.buyers ? '1' : '0';
      sel.addEventListener('change', function () {
        if (state.tab === 'orders') state.status = sel.value;
        else state.buyers = sel.value === '1';
        load(true);
      });
      bar.appendChild(sel);
      if (state.tab === 'orders') bar.appendChild(btn('Download (Excel)', 'b', download));
    }

    function query() {
      var p = new URLSearchParams();
      if (state.q) p.set('q', state.q);
      if (state.tab === 'orders' && state.status) p.set('status', state.status);
      if (state.tab === 'customers' && state.buyers) p.set('buyers', '1');
      return p;
    }

    function download() {
      call('/orders.csv?' + query(), { raw: true })
        .then(function (r) {
          return r.blob();
        })
        .then(function (b) {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(b);
          a.download = 'orders.csv';
          document.body.appendChild(a);
          a.click();
          setTimeout(function () {
            URL.revokeObjectURL(a.href);
            a.remove();
          }, 1000);
        })
        .catch(function (e) {
          failed(e, list);
        });
    }

    function load(reset) {
      if (reset) {
        state.page = 1;
        list.textContent = '';
        list.appendChild(h('div', 'muted', 'Loading…'));
        summary();
      }
      var p = query();
      p.set('page', String(state.page));
      var path = state.tab === 'orders' ? '/orders?' : '/customers?';
      var tab = state.tab;
      call(path + p)
        .then(function (r) {
          if (tab !== state.tab) return;
          if (state.page === 1) list.textContent = '';
          var rows = tab === 'orders' ? r.orders : r.customers;
          if (!rows.length && state.page === 1)
            list.appendChild(
              h('div', 'muted', tab === 'orders' ? 'No orders yet.' : 'No customers yet.'),
            );
          rows.forEach(function (x) {
            list.appendChild(tab === 'orders' ? orderRow(x) : customerRow(x));
          });
          moreBox.textContent = '';
          if (r.more)
            moreBox.appendChild(
              btn('Show more', 'b', function () {
                state.page += 1;
                load(false);
              }),
            );
        })
        .catch(function (e) {
          failed(e, list);
        });
    }

    drawTabs();
    drawBar();
    load(true);
    clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (state.page === 1 && !document.hidden) load(true);
    }, 60000);
  }

  function open() {
    if (tabBtn) {
      tabBtn.remove();
      tabBtn = null;
    }
    if (getToken()) showList();
    else lockScreen();
  }

  // Pasted into an admin area (only the owner sees it): show the Orders button without asking.
  function adminPage() {
    return /(^|\/)(wp-admin|admin|administrator|dashboard|backend|backoffice|panel|manage|cpanel)(\/|$|\.)/i.test(
      location.pathname,
    );
  }

  call('/info')
    .then(function (r) {
      state.business = r.business;
      var asked = /^#orders(-box)?$/i.test(location.hash);
      if (inlineEl || asked) open();
      else if (getToken() || always || adminPage()) showTab();
      window.addEventListener('hashchange', function () {
        if (/^#orders(-box)?$/i.test(location.hash) && !wrap.querySelector('.panel')) open();
      });
    })
    .catch(function () {
      /* switched off, wrong website or not in the plan: stay invisible */
    });
})();
