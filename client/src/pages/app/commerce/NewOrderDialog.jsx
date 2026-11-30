import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';

/** Take an order for a customer (phone order, walk-in, or from a chat). */
export default function NewOrderDialog({ onClose, conversationId = null, customer = null }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [lines, setLines] = useState([]);
  const [c, setC] = useState({
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
  });
  const [fulfilment, setFulfilment] = useState('pickup');
  const [zoneId, setZoneId] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [coupon, setCoupon] = useState('');
  const [sendLink, setSendLink] = useState(Boolean(conversationId));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const products = useQuery({
    queryKey: ['products-pick', workspace.id, q],
    queryFn: () =>
      api.get(`/w/${workspace.id}/products?status=active${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  });
  const zones = useQuery({
    queryKey: ['zones', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/delivery-zones`),
  });
  const add = (p, v = null) =>
    setLines((ls) => {
      const key = `${p.id}:${v?.id ?? ''}`;
      const i = ls.findIndex((l) => l.key === key);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, qty: l.qty + 1 } : l));
      return [
        ...ls,
        {
          key,
          productId: p.id,
          variantId: v?.id ?? null,
          name: v ? `${p.name} (${v.name})` : p.name,
          unit: v?.price ?? p.price,
          currency: p.currency,
          qty: 1,
        },
      ];
    });
  const subtotal = lines.reduce((a, l) => a + l.unit * l.qty, 0);
  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      const r = await api.post(`/w/${workspace.id}/orders`, {
        items: lines.map((l) => ({ productId: l.productId, variantId: l.variantId, qty: l.qty })),
        customer: { name: c.name, phone: c.phone || null, email: c.email || null },
        fulfilment,
        zoneId: fulfilment === 'delivery' ? zoneId || null : null,
        address: fulfilment === 'delivery' ? address : null,
        note: note || null,
        couponCode: coupon || null,
        conversationId,
        sendPaymentLink: sendLink,
      });
      qc.invalidateQueries({ queryKey: ['orders', workspace.id] });
      qc.invalidateQueries({ queryKey: ['commerce-summary', workspace.id] });
      toast.success(
        `Order #${r.order.number} created${r.payment && conversationId ? ' and payment link sent' : ''}`,
      );
      onClose();
      navigate(wsPath(workspace, `orders/${r.order.id}`));
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      size="xl"
      title="New order"
      description="For phone, walk-in or chat orders. Stock is reserved when you create it."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={saving} disabled={!lines.length || !c.name.trim()}>
            Create order
          </Button>
        </>
      }
    >
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <Input
            placeholder="Search products"
            aria-label="Search products"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <ul
            className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border"
            aria-label="Products"
          >
            {(products.data?.products ?? []).map((p) => (
              <li key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {p.name} <span className="text-muted-foreground">· {p.priceLabel}</span>
                  {!p.inStock && <span className="text-danger"> · sold out</span>}
                </span>
                {p.variants.length ? (
                  <Select
                    aria-label={`Option for ${p.name}`}
                    className="h-8 w-32"
                    value=""
                    onChange={(e) =>
                      e.target.value &&
                      add(
                        p,
                        p.variants.find((v) => v.id === e.target.value),
                      )
                    }
                  >
                    <option value="">Add…</option>
                    {p.variants.map((v) => (
                      <option key={v.id} value={v.id} disabled={!v.inStock}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Button size="sm" variant="outline" disabled={!p.inStock} onClick={() => add(p)}>
                    Add
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {lines.length > 0 && (
            <div className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm">
              {lines.map((l) => (
                <div key={l.key} className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    className="h-8 w-16"
                    aria-label={`Quantity of ${l.name}`}
                    value={l.qty}
                    onChange={(e) =>
                      setLines((ls) =>
                        ls.map((x) =>
                          x.key === l.key
                            ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) }
                            : x,
                        ),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">{l.name}</span>
                  <span className="tabular-nums">{formatMoney(l.unit * l.qty, l.currency)}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove ${l.name}`}
                    onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
              <div className="flex justify-between border-t border-border pt-2 font-medium">
                <span>Subtotal</span>
                <span>{formatMoney(subtotal, lines[0]?.currency ?? workspace.currency)}</span>
              </div>
            </div>
          )}
        </div>
        <div className="min-w-0 space-y-3">
          <Field label="Customer name" error={errors['customer.name']}>
            {(a) => (
              <Input {...a} value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} />
            )}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Phone" optional error={errors['customer.phone']}>
              {(a) => (
                <Input
                  {...a}
                  type="tel"
                  value={c.phone}
                  onChange={(e) => setC({ ...c, phone: e.target.value })}
                />
              )}
            </Field>
            <Field label="Email" optional error={errors['customer.email']}>
              {(a) => (
                <Input
                  {...a}
                  type="email"
                  value={c.email}
                  onChange={(e) => setC({ ...c, email: e.target.value })}
                />
              )}
            </Field>
          </div>
          <Field label="Fulfilment">
            {(a) => (
              <Select {...a} value={fulfilment} onChange={(e) => setFulfilment(e.target.value)}>
                <option value="pickup">Pickup</option>
                <option value="delivery">Delivery</option>
              </Select>
            )}
          </Field>
          {fulfilment === 'delivery' && (
            <>
              {(zones.data?.zones ?? []).length > 0 && (
                <Field label="Delivery area" error={errors.zoneId}>
                  {(a) => (
                    <Select {...a} value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                      <option value="">Choose…</option>
                      {zones.data.zones.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.name} · {z.feeLabel}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              <Field label="Address" error={errors.address}>
                {(a) => (
                  <Textarea
                    {...a}
                    rows={2}
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                  />
                )}
              </Field>
            </>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Discount code" optional>
              {(a) => (
                <Input
                  {...a}
                  value={coupon}
                  onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                />
              )}
            </Field>
            <Field label="Note" optional>
              {(a) => <Input {...a} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={sendLink}
              onChange={(e) => setSendLink(e.target.checked)}
            />
            {conversationId ? 'Send the payment link in the chat' : 'Create a payment link'}
          </label>
        </div>
      </div>
    </Dialog>
  );
}
