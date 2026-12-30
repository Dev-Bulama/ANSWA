// D-221: restaurant settings (kitchen hours, ready times, dine-in tables) inside Delivery & shop.
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { HoursEditor } from '@/pages/app/bookings/common';

function Row({ label, hint, checked, onChange, disabled }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </div>
      <div className="shrink-0">
        <Switch label={label} checked={Boolean(checked)} onChange={onChange} disabled={disabled} />
      </div>
    </div>
  );
}

export default function KitchenCard({ value, onChange, disabled }) {
  const k = value;
  const set = (patch) => onChange({ ...k, ...patch });
  const num = (v) => Math.max(0, Math.min(600, Number(v) || 0));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Restaurant & kitchen</CardTitle>
        <CardDescription>
          For restaurants, eateries and food vendors. Save to apply.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Row
          label="Only take orders when the kitchen is open"
          hint="Outside these hours the shop and your assistant tell customers when you open."
          checked={k.hoursOn}
          onChange={(v) => set({ hoursOn: v })}
          disabled={disabled}
        />
        {k.hoursOn && (
          <>
            <HoursEditor value={k.hours} onChange={(h) => set({ hours: h })} disabled={disabled} />
            <Field label="Message when closed" optional hint="Leave empty to say when you open.">
              {(a) => (
                <Textarea
                  {...a}
                  rows={2}
                  disabled={disabled}
                  value={k.closedMessage}
                  onChange={(e) => set({ closedMessage: e.target.value })}
                />
              )}
            </Field>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Cooking time (minutes)" hint="0 = don’t give a time.">
            {(a) => (
              <Input
                {...a}
                type="number"
                min={0}
                max={600}
                disabled={disabled}
                value={k.prepMinutes}
                onChange={(e) => set({ prepMinutes: num(e.target.value) })}
              />
            )}
          </Field>
          <Field label="Delivery time (minutes)" hint="Added for delivery orders.">
            {(a) => (
              <Input
                {...a}
                type="number"
                min={0}
                max={600}
                disabled={disabled}
                value={k.deliveryMinutes}
                onChange={(e) => set({ deliveryMinutes: num(e.target.value) })}
              />
            )}
          </Field>
        </div>
        <Row
          label="Order from the table (QR codes)"
          hint="Guests scan the code on their table, order and pay from their phone."
          checked={k.dineIn.enabled}
          onChange={(v) => set({ dineIn: { ...k.dineIn, enabled: v } })}
          disabled={disabled}
        />
        {k.dineIn.enabled && (
          <Field label="Number of tables">
            {(a) => (
              <Input
                {...a}
                type="number"
                min={1}
                max={200}
                className="w-28"
                disabled={disabled}
                value={k.dineIn.tables}
                onChange={(e) =>
                  set({
                    dineIn: {
                      ...k.dineIn,
                      tables: Math.max(1, Math.min(200, Number(e.target.value) || 1)),
                    },
                  })
                }
              />
            )}
          </Field>
        )}
      </CardContent>
    </Card>
  );
}

/** Printable QR code per table (after the dine-in setting is saved). */
export function TableCodes({ workspace }) {
  const q = useQuery({
    queryKey: ['kitchen', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/kitchen`),
  });
  const tables = q.data?.tables ?? [];
  if (!tables.length) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Table QR codes</CardTitle>
        <CardDescription>
          Print each one and put it on its table. Orders show the table number.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {tables.map((t) => (
          <a
            key={t.table}
            href={t.qr}
            download={`table-${t.table}.png`}
            className="flex flex-col items-center gap-1 rounded-lg border border-border p-2 text-sm hover:bg-muted"
          >
            <img src={t.qr} alt={`QR code for table ${t.table}`} className="size-24" />
            <span className="flex items-center gap-1 font-medium">
              Table {t.table} <Download className="size-3.5" aria-hidden />
            </span>
          </a>
        ))}
      </CardContent>
    </Card>
  );
}
