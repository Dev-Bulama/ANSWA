import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Switch, Textarea } from '@/components/ui/form';
import { ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';
import { CommerceTabs, isFoodBusiness, toMajorInput, toMinor } from './common';
import UtilityProviderCard from './UtilityProviderCard';
import KitchenCard, { TableCodes } from './KitchenCard';
import PrintersCard from './PrintersCard';

export default function CommerceSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const sq = useQuery({
    queryKey: ['commerce-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/settings`),
  });
  const zq = useQuery({
    queryKey: ['zones', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/delivery-zones`),
  });
  const [s, setS] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (sq.data) setS(sq.data.settings);
  }, [sq.data]);
  if (sq.error) return <ErrorState error={sq.error} onRetry={sq.refetch} />;
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.put(`/w/${workspace.id}/commerce/settings`, {
        ...s,
        minOrder: Number(s.minOrder) || 0,
      });
      qc.setQueryData(['commerce-settings', workspace.id], { ...sq.data, settings: r.settings });
      qc.invalidateQueries({ queryKey: ['kitchen', workspace.id] });
      toast.success('Settings saved');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const shopUrl = `${location.origin}/s/${workspace.slug}`;
  return (
    <div>
      <PageHeader
        title="Orders & Products"
        description="How customers receive their orders, your online shop, and automatic follow-ups."
      />
      <CommerceTabs />
      {!s ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="min-w-0 space-y-4">
            <Zones zones={zq.data?.zones} canManage={canManage} />
            <Card>
              <CardHeader>
                <CardTitle>Delivery & pickup</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <Toggle
                  label="Offer delivery"
                  checked={s.delivery}
                  onChange={(v) => setS({ ...s, delivery: v })}
                  disabled={!canManage}
                />
                <Toggle
                  label="Offer pickup"
                  checked={s.pickup.enabled}
                  onChange={(v) => setS({ ...s, pickup: { ...s.pickup, enabled: v } })}
                  disabled={!canManage}
                />
                {s.pickup.enabled && (
                  <>
                    <Field label="Pickup address">
                      {(a) => (
                        <Input
                          {...a}
                          disabled={!canManage}
                          value={s.pickup.address}
                          onChange={(e) =>
                            setS({ ...s, pickup: { ...s.pickup, address: e.target.value } })
                          }
                        />
                      )}
                    </Field>
                    <Field label="Pickup note">
                      {(a) => (
                        <Input
                          {...a}
                          disabled={!canManage}
                          value={s.pickup.note}
                          onChange={(e) =>
                            setS({ ...s, pickup: { ...s.pickup, note: e.target.value } })
                          }
                        />
                      )}
                    </Field>
                  </>
                )}
                <Toggle
                  label="Allow pay on delivery / at pickup"
                  checked={s.payOnDelivery}
                  onChange={(v) => setS({ ...s, payOnDelivery: v })}
                  disabled={!canManage}
                />
                <Field label={`Minimum order (${workspace.currency ?? 'NGN'})`} optional>
                  {(a) => (
                    <Input
                      {...a}
                      disabled={!canManage}
                      inputMode="decimal"
                      value={toMajorInput(s.minOrder) === '0' ? '' : toMajorInput(s.minOrder)}
                      onChange={(e) => setS({ ...s, minOrder: toMinor(e.target.value) })}
                    />
                  )}
                </Field>
              </CardContent>
            </Card>
            {(isFoodBusiness(workspace) ||
              s.kitchen.hoursOn ||
              s.kitchen.dineIn.enabled ||
              s.kitchen.prepMinutes > 0) && (
              <KitchenCard
                value={s.kitchen}
                onChange={(k) => setS({ ...s, kitchen: k })}
                disabled={!canManage}
              />
            )}
            <Card>
              <CardHeader>
                <CardTitle>Automatic messages</CardTitle>
                <CardDescription>
                  Sent in the customer’s chat when the channel allows it (e.g. inside WhatsApp’s
                  24-hour window).
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <Toggle
                  label="Follow up when someone asks about a product but doesn’t order"
                  checked={s.followUp.enabled}
                  onChange={(v) => setS({ ...s, followUp: { ...s.followUp, enabled: v } })}
                  disabled={!canManage}
                />
                {s.followUp.enabled && (
                  <>
                    <Field label="After (hours)">
                      {(a) => (
                        <Input
                          {...a}
                          disabled={!canManage}
                          type="number"
                          min={1}
                          max={72}
                          className="w-28"
                          value={s.followUp.hours}
                          onChange={(e) =>
                            setS({
                              ...s,
                              followUp: { ...s.followUp, hours: Number(e.target.value) },
                            })
                          }
                        />
                      )}
                    </Field>
                    <Field label="Message" hint="Use {{name}} and {{product}}.">
                      {(a) => (
                        <Textarea
                          {...a}
                          disabled={!canManage}
                          rows={2}
                          value={s.followUp.message}
                          onChange={(e) =>
                            setS({ ...s, followUp: { ...s.followUp, message: e.target.value } })
                          }
                        />
                      )}
                    </Field>
                  </>
                )}
                <Field
                  label="Back-in-stock message"
                  hint="Sent to customers who tapped “Notify me”. Use {{product}}."
                >
                  {(a) => (
                    <Textarea
                      {...a}
                      disabled={!canManage}
                      rows={2}
                      value={s.restockMessage}
                      onChange={(e) => setS({ ...s, restockMessage: e.target.value })}
                    />
                  )}
                </Field>
              </CardContent>
              {canManage && (
                <CardFooter className="justify-end">
                  <Button onClick={save} loading={saving}>
                    Save
                  </Button>
                </CardFooter>
              )}
            </Card>
          </div>
          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Your online shop</CardTitle>
                <CardDescription>
                  Share it on Instagram, WhatsApp status or your website.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Toggle
                  label="Shop page is live"
                  checked={s.shopEnabled}
                  onChange={(v) => setS({ ...s, shopEnabled: v })}
                  disabled={!canManage}
                />
                <Snippet code={shopUrl} />
                <a
                  href={shopUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Open shop <ExternalLink className="size-4" />
                </a>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Getting paid</CardTitle>
                <CardDescription>
                  Connect Paystack, Flutterwave or Stripe so customers can pay online. Money goes
                  straight to your account.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  to={wsPath(workspace, 'settings/payments')}
                  className={buttonVariants({ size: 'sm' })}
                >
                  Payment settings
                </Link>
              </CardContent>
            </Card>
            <TableCodes workspace={workspace} />
            {isFoodBusiness(workspace) && (
              <PrintersCard workspace={workspace} canManage={canManage} />
            )}
            <UtilityProviderCard workspace={workspace} canManage={canManage} />
          </div>
        </div>
      )}
    </div>
  );
}

function Toggle({ label, checked, onChange, disabled }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-sm">{label}</span>
      <Switch label={label} checked={Boolean(checked)} onChange={onChange} disabled={disabled} />
    </div>
  );
}

function Zones({ zones, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [draft, setDraft] = useState({ name: '', fee: '', freeOver: '', eta: '' });
  const [errors, setErrors] = useState({});
  const add = async () => {
    try {
      await api.post(`/w/${workspace.id}/delivery-zones`, {
        name: draft.name,
        fee: toMinor(draft.fee),
        freeOver: draft.freeOver ? toMinor(draft.freeOver) : null,
        eta: draft.eta || null,
      });
      setDraft({ name: '', fee: '', freeOver: '', eta: '' });
      setErrors({});
      qc.invalidateQueries({ queryKey: ['zones', workspace.id] });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    }
  };
  const remove = async (z) => {
    await api.del(`/w/${workspace.id}/delivery-zones/${z.id}`);
    qc.invalidateQueries({ queryKey: ['zones', workspace.id] });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Delivery areas & fees</CardTitle>
        <CardDescription>
          Customers pick their area at checkout and the fee is added automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!zones ? (
          <Skeleton className="h-20" />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {!zones.length && (
              <li className="px-3 py-3 text-sm text-muted-foreground">
                No delivery areas yet: delivery is free everywhere.
              </li>
            )}
            {zones.map((z) => (
              <li key={z.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{z.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {z.eta ?? 'No delivery time set'}
                    {z.freeOver != null && ` · free over ${(z.freeOver / 100).toLocaleString()}`}
                  </span>
                </span>
                <span className="tabular-nums">{z.feeLabel}</span>
                {canManage && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${z.name}`}
                    onClick={() => remove(z)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canManage && (
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_7rem_minmax(0,9rem)_auto] sm:items-end">
            <Field label="Area" error={errors.name}>
              {(a) => (
                <Input
                  {...a}
                  placeholder="Yaba & Surulere"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              )}
            </Field>
            <Field label="Fee" error={errors.fee}>
              {(a) => (
                <Input
                  {...a}
                  inputMode="decimal"
                  placeholder="1500"
                  value={draft.fee}
                  onChange={(e) => setDraft({ ...draft, fee: e.target.value })}
                />
              )}
            </Field>
            <Field label="Free over">
              {(a) => (
                <Input
                  {...a}
                  inputMode="decimal"
                  placeholder="—"
                  value={draft.freeOver}
                  onChange={(e) => setDraft({ ...draft, freeOver: e.target.value })}
                />
              )}
            </Field>
            <Field label="Delivery time">
              {(a) => (
                <Input
                  {...a}
                  placeholder="Same day"
                  value={draft.eta}
                  onChange={(e) => setDraft({ ...draft, eta: e.target.value })}
                />
              )}
            </Field>
            <Button variant="outline" onClick={add} disabled={!draft.name}>
              <Plus className="size-4" /> Add
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
