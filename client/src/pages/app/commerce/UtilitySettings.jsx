import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { toMajorInput, toMinor } from './common';

/** Starting points for "Sell tokens, airtime & data" (D-110). Money in major units. */
export const UTILITY_PRESETS = {
  electricity: {
    name: 'Prepaid electricity token',
    description:
      'Buy prepaid electricity tokens for any meter. Send your meter number and amount, pay online, and get your token in seconds.',
    utility: {
      service: 'electricity',
      meterType: 'ask',
      amountMode: 'custom',
      min: '1000',
      max: '100000',
      fee: '100',
      instructions: 'Type the 20-digit token on your meter keypad and press Enter.',
    },
  },
  airtime: {
    name: 'MTN airtime',
    description: 'Instant MTN airtime top-up for any number.',
    utility: { service: 'airtime', amountMode: 'custom', min: '100', max: '50000', fee: '0' },
  },
  data: {
    name: 'MTN data bundle',
    description: 'MTN data plans delivered to any number in seconds.',
    utility: { service: 'data', amountMode: 'fixed', min: '', max: '', fee: '0' },
    options: [{ name: 'Plan', values: '1GB · 30 days, 2GB · 30 days, 5GB · 30 days' }],
    prices: ['1000', '2000', '4500'],
  },
  cable: {
    name: 'DStv subscription',
    description: 'Renew your DStv subscription without leaving the chat.',
    utility: { service: 'cable', amountMode: 'fixed', min: '', max: '', fee: '100' },
    options: [{ name: 'Package', values: 'Padi, Yanga, Confam, Compact' }],
    prices: ['4400', '6000', '11000', '19000'],
  },
};

export const UTILITY_DEFAULT = {
  service: 'electricity',
  serviceId: '',
  meterType: 'prepaid',
  amountMode: 'custom',
  min: '1000',
  max: '100000',
  fee: '0',
  delivery: 'manual',
  accountLabel: '',
  instructions: '',
};

/** Product → editor state. */
export function utilityToForm(u) {
  if (!u) return UTILITY_DEFAULT;
  return {
    service: u.service,
    serviceId: u.serviceId ?? '',
    meterType: u.meterType,
    amountMode: u.amountMode,
    min: toMajorInput(u.min),
    max: toMajorInput(u.max),
    fee: toMajorInput(u.fee),
    delivery: u.delivery,
    accountLabel: u.accountLabel ?? '',
    instructions: u.instructions ?? '',
  };
}

/** Editor state → API body. */
export function utilityToBody(u) {
  return {
    service: u.service,
    serviceId: u.serviceId || null,
    meterType: u.meterType,
    amountMode: u.amountMode,
    min: u.amountMode === 'custom' && u.min !== '' ? toMinor(u.min) : null,
    max: u.amountMode === 'custom' && u.max !== '' ? toMinor(u.max) : null,
    fee: toMinor(u.fee || 0),
    delivery: u.delivery,
    accountLabel: u.accountLabel || null,
    instructions: u.instructions || null,
  };
}

/** The utility card in the product editor: what to ask, how much, how it's delivered. */
export function UtilityCard({ workspace, value, onChange, errors, onPlans, hasPlans }) {
  const info = useQuery({
    queryKey: ['commerce-utility', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/commerce/utility`),
  });
  const [loading, setLoading] = useState(false);
  const services = info.data?.services ?? {};
  const svc = services[value.service];
  const provider = info.data?.provider;
  const set = (k) => (e) => onChange({ ...value, [k]: e?.target ? e.target.value : e });
  const cur = workspace.currency ?? 'NGN';
  const e = (k) => errors[`utility.${k}`];

  const loadPlans = async () => {
    if (!value.serviceId) return toast.error('Choose the provider service first.');
    setLoading(true);
    try {
      const r = await api.get(
        `/w/${workspace.id}/commerce/utility/plans?serviceId=${encodeURIComponent(value.serviceId)}`,
      );
      if (!r.plans.length) toast.message('No plans found for that service.');
      else onPlans(r.plans);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Zap className="size-4 text-primary" /> Token, airtime &amp; bills
        </CardTitle>
        <CardDescription>
          Customers buy this right in the chat (WhatsApp, website, SMS…) or your shop: they send the{' '}
          {svc?.account?.toLowerCase() ?? 'account number'}, pay online, and get their{' '}
          {value.service === 'electricity' ? 'token' : 'recharge'} in the same chat.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="What you sell" error={e('service')}>
            {(a) => (
              <Select {...a} value={value.service} onChange={set('service')}>
                {Object.entries(services).map(([k, s]) => (
                  <option key={k} value={k}>
                    {s.label}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="Customer enters"
            optional
            hint={`Default: “${svc?.account ?? 'Account number'}”`}
            error={e('accountLabel')}
          >
            {(a) => (
              <Input
                {...a}
                value={value.accountLabel}
                onChange={set('accountLabel')}
                placeholder={svc?.account}
              />
            )}
          </Field>
        </div>
        {value.service === 'electricity' && (
          <Field label="Meter type">
            {(a) => (
              <Select {...a} value={value.meterType} onChange={set('meterType')}>
                <option value="prepaid">Prepaid only</option>
                <option value="postpaid">Postpaid only</option>
                <option value="ask">Ask the customer (prepaid or postpaid)</option>
              </Select>
            )}
          </Field>
        )}
        <Field label="Amount">
          {(a) => (
            <Select {...a} value={value.amountMode} onChange={set('amountMode')}>
              <option value="custom">Customer types any amount (tokens, airtime)</option>
              <option value="fixed">
                Fixed price, or plans below (data bundles, TV packages, PINs)
              </option>
            </Select>
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          {value.amountMode === 'custom' && (
            <>
              <Field label={`Minimum (${cur})`} error={e('min')}>
                {(a) => (
                  <Input {...a} inputMode="decimal" value={value.min} onChange={set('min')} />
                )}
              </Field>
              <Field label={`Maximum (${cur})`} error={e('max')}>
                {(a) => (
                  <Input {...a} inputMode="decimal" value={value.max} onChange={set('max')} />
                )}
              </Field>
            </>
          )}
          <Field
            label={`Service charge (${cur})`}
            optional
            hint="Added to every purchase"
            error={e('fee')}
          >
            {(a) => <Input {...a} inputMode="decimal" value={value.fee} onChange={set('fee')} />}
          </Field>
        </div>
        <Field
          label="Delivery"
          hint={
            value.delivery === 'manual'
              ? 'Customers wait until someone on your team sends it. Choose Automatic to deliver instantly, day and night.'
              : undefined
          }
        >
          {(a) => (
            <Select {...a} value={value.delivery} onChange={set('delivery')}>
              <option value="manual">
                My team sends the token/confirmation (we alert you after payment)
              </option>
              <option value="auto">Automatic from my VTpass wallet (instant, 24/7)</option>
            </Select>
          )}
        </Field>
        {value.delivery === 'auto' && (
          <>
            <Field
              label="Provider service ID"
              hint="As VTpass names it, e.g. ikeja-electric, mtn, mtn-data, dstv"
              error={e('serviceId')}
            >
              {(a) => (
                <>
                  <Input
                    {...a}
                    list="utility-service-ids"
                    value={value.serviceId}
                    onChange={set('serviceId')}
                    placeholder={svc?.providers?.[0]?.id}
                  />
                  <datalist id="utility-service-ids">
                    {(svc?.providers ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </datalist>
                </>
              )}
            </Field>
            {['data', 'cable'].includes(value.service) && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={loadPlans}
                  loading={loading}
                >
                  <Download className="size-4" /> Load plans from VTpass
                </Button>
                <span className="text-xs text-muted-foreground">
                  {hasPlans
                    ? 'Each plan’s SKU is its VTpass plan code.'
                    : 'Fills the plans below with names, prices and plan codes.'}
                </span>
              </div>
            )}
            {provider && !provider.connected && (
              <Alert
                variant={provider.demo ? 'info' : 'warning'}
                title={
                  provider.demo
                    ? 'Demo Mode: purchases are simulated with a sample token'
                    : 'Connect your VTpass account to deliver automatically'
                }
              >
                Until it’s connected, paid orders come to your team to send by hand.{' '}
                <Link className="underline" to={wsPath(workspace, 'orders/settings')}>
                  Connect VTpass
                </Link>
              </Alert>
            )}
          </>
        )}
        <Field
          label="Instructions sent with it"
          optional
          hint="e.g. “Type the 20 digits on your meter keypad and press Enter.”"
          error={e('instructions')}
        >
          {(a) => (
            <Textarea {...a} rows={2} value={value.instructions} onChange={set('instructions')} />
          )}
        </Field>
      </CardContent>
    </Card>
  );
}
