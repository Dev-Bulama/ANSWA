// D-222: print a kitchen ticket on any printer this computer or tablet can use (USB, Bluetooth, Wi-Fi),
// through the browser's print dialog. In Chrome started with --kiosk-printing it prints without asking.

const WHERE = {
  table: (o) => `TABLE ${o.table}`,
  delivery: () => 'DELIVERY',
  pickup: () => 'PICKUP',
};

/** `order` is a Kitchen screen ticket (`/commerce/kitchen/orders`). */
export function printTicket(order, { business = '', paper = 80 } = {}) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.title = 'Kitchen ticket';
  Object.assign(frame.style, {
    position: 'fixed',
    right: '0',
    bottom: '0',
    width: '0',
    height: '0',
    border: '0',
  });
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.open();
  doc.write(
    '<!doctype html><html><head><meta charset="utf-8"><title>Ticket</title></head><body></body></html>',
  );
  doc.close();
  const style = doc.createElement('style');
  style.textContent = `@page{size:${paper}mm auto;margin:0}body{margin:0;padding:3mm;width:${paper - 6}mm;font:13px/1.35 ui-monospace,Menlo,Consolas,monospace;color:#000}
h1{font-size:15px;text-align:center;margin:0}h2{font-size:20px;text-align:center;margin:2mm 0}p{margin:0}.c{text-align:center}
hr{border:0;border-top:1px dashed #000;margin:2mm 0}li{list-style:none;font-size:15px;font-weight:700;margin:1mm 0}ul{padding:0;margin:0}.n{font-size:14px;font-weight:700}`;
  doc.head.appendChild(style);
  const add = (tag, text, cls) => {
    const el = doc.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  if (business) add('h1', business);
  add('h2', `#${order.number} · ${(WHERE[order.fulfilment] ?? (() => ''))(order)}`);
  add('p', new Date(order.createdAt).toLocaleString(), 'c');
  add('hr');
  const ul = add('ul');
  for (const i of order.items) {
    const li = doc.createElement('li');
    li.textContent = `${i.qty} x ${i.name}`;
    ul.appendChild(li);
  }
  if (order.note) {
    add('hr');
    add('p', `NOTE: ${order.note}`, 'n');
  }
  add('hr');
  if (order.customer) add('p', order.customer);
  if (order.phone && order.fulfilment !== 'table') add('p', order.phone);
  add(
    'p',
    order.paid
      ? `PAID ${order.total}`
      : order.payOnDelivery
        ? `COLLECT ${order.total}`
        : `UNPAID ${order.total}`,
  );
  const done = () => setTimeout(() => frame.remove(), 1000);
  frame.contentWindow.addEventListener('afterprint', done);
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.isConnected && frame.remove(), 60_000);
}
