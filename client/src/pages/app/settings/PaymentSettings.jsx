import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';
import PaymentAlertsCard from './PaymentAlertsCard';
import BankTransferCard from './BankTransferCard';

const PROVIDERS = {
  paystack: {
    name: 'Paystack',
    blurb: 'Cards, bank transfer and USSD in Nigeria, Ghana, Kenya and South Africa.',
    keyLabel: 'Secret key',
    placeholder: 'sk_live_…',
    where: 'Paystack dashboard → Settings → API Keys & Webhooks',
    webhookStep: 'Paste this as the Webhook URL on the same Paystack page:',
  },
  flutterwave: {
    name: 'Flutterwave',
    blurb: 'Cards, transfers, mobile money and USSD across Africa.',
    keyLabel: 'Secret key',
    placeholder: 'FLWSECK-…',
    where: 'Flutterwave dashboard → Settings → API Keys',
    webhookStep:
      'Flutterwave dashboard → Settings → Webhooks: paste this URL and the secret hash below.',
  },
  stripe: {
    name: 'Stripe',
    blurb: 'Cards, Apple Pay and Google Pay in the US, UK, Europe and more.',
    keyLabel: 'Secret key',
    placeholder: 'sk_live_…',
    where: 'Stripe dashboard → Developers → API keys',
    webhookStep: null, // we create the webhook for them
  },
  // D-177: a PayPal REST app (Client ID + Secret). No naira: for USD, GBP, EUR and other currencies.
  paypal: {
    name: 'PayPal',
    blurb:
      'PayPal balance and cards, in US dollars, pounds, euros and other currencies (not naira).',
    where: 'developer.paypal.com → Apps & Credentials → your app',
    webhookStep: null, // we create the webhook for them
    fields: [
      { key: 'clientId', label: 'Client ID', placeholder: 'AXy…', secret: false },
      { key: 'clientSecret', label: 'Secret', placeholder: 'EL…', secret: true },
    ],
    modes: true,
  },
};

const fieldsOf = (meta) =>
  meta.fields ?? [
    { key: 'secretKey', label: meta.keyLabel, placeholder: meta.placeholder, secret: true },
  ];

export default function PaymentSettings() {
  const { workspace } = useWorkspace();
  const canManage = workspace.role === 'owner';
  const q = useQuery({
    queryKey: ['payment-accounts', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/payments/accounts`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const { accounts, providers, demo } = q.data;
  const order =
    workspace.currency === 'USD'
      ? ['stripe', 'paypal', 'paystack', 'flutterwave']
      : ['paystack', 'flutterwave', 'stripe', 'paypal'];
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">Payments</h2>
        <p className="text-sm text-muted-foreground">
          Customers pay you directly through your own payment account. We never hold your money, and
          keys are stored encrypted.
        </p>
      </div>
      {!accounts.length && demo && (
        <Alert variant="info" title="Demo payments are on">
          Until you connect a provider, checkout uses a demo payment page so you can try the whole
          flow. No real money moves.
        </Alert>
      )}
      {!canManage && (
        <Alert variant="warning" title="Only the workspace owner can change payment accounts" />
      )}
      {order
        .filter((p) => providers[p])
        .map((p) => (
          <ProviderCard
            key={p}
            provider={p}
            account={accounts.find((a) => a.provider === p)}
            canManage={canManage}
            multiple={accounts.length > 1}
          />
        ))}
      <BankTransferCard canManage={canManage} />
      <PaymentAlertsCard canManage={canManage} />
    </div>
  );
}

function ProviderCard({ provider, account, canManage, multiple }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const meta = PROVIDERS[provider];
  const [vals, setVals] = useState({});
  const [mode, setMode] = useState('live');
  const fields = fieldsOf(meta);
  const filled = fields.every((f) => String(vals[f.key] ?? '').trim());
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [remove, setRemove] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['payment-accounts', workspace.id] });
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = Object.fromEntries(fields.map((f) => [f.key, String(vals[f.key]).trim()]));
      if (meta.modes) body.mode = mode;
      const r = await api.put(`/w/${workspace.id}/payments/accounts/${provider}`, body);
      toast.success(`${meta.name} connected${r.account.testMode ? ' (test mode)' : ''}`);
      setVals({});
      setEditing(false);
      refresh();
    } catch (err) {
      setError(fields.map((f) => err.fields?.[f.key]).find(Boolean) ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader className="flex-row items-start gap-3 space-y-0">
        <div className="min-w-0 flex-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {meta.name}
            {account && (
              <Badge variant={account.status === 'active' ? 'success' : 'danger'}>
                {account.status === 'active' ? 'Connected' : 'Needs attention'}
              </Badge>
            )}
            {account?.testMode && <Badge variant="warning">Test mode</Badge>}
            {account?.isDefault && multiple && <Badge variant="outline">Default</Badge>}
          </CardTitle>
          <CardDescription>{meta.blurb}</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {account?.lastError && (
          <Alert variant="danger" title="Last error">
            {account.lastError}
          </Alert>
        )}
        {account && !editing ? (
          <>
            {account.webhook.automatic ? (
              <p className="flex items-center gap-2 text-sm text-success">
                <CheckCircle2 className="size-4" /> Payment notifications were set up automatically.
              </p>
            ) : (
              meta.webhookStep && (
                <div className="space-y-2 text-sm">
                  <p>{meta.webhookStep}</p>
                  <Snippet code={account.webhook.url} />
                  {account.webhook.secretHash && (
                    <>
                      <p>Secret hash</p>
                      <Snippet code={account.webhook.secretHash} />
                    </>
                  )}
                </div>
              )
            )}
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                  Replace key
                </Button>
                {multiple && !account.isDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      await api.post(`/w/${workspace.id}/payments/accounts/${provider}/default`);
                      refresh();
                    }}
                  >
                    Make default
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="text-danger"
                  onClick={() => setRemove(true)}
                >
                  Disconnect
                </Button>
              </div>
            )}
          </>
        ) : (
          canManage && (
            <div className="space-y-3">
              {fields.map((f, i) => (
                <Field
                  key={f.key}
                  label={f.label}
                  hint={
                    i === fields.length - 1
                      ? `Find it in ${meta.where}. Use a test key first if you like.`
                      : undefined
                  }
                  error={i === fields.length - 1 ? error : undefined}
                >
                  {(a) => (
                    <Input
                      {...a}
                      type={f.secret ? 'password' : 'text'}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={f.placeholder}
                      value={vals[f.key] ?? ''}
                      onChange={(e) => setVals((v) => ({ ...v, [f.key]: e.target.value }))}
                    />
                  )}
                </Field>
              ))}
              {meta.modes && (
                <Field
                  label="Which credentials"
                  hint="Sandbox keys are for testing with PayPal’s test accounts; no real money moves."
                >
                  {(a) => (
                    <Select {...a} value={mode} onChange={(e) => setMode(e.target.value)}>
                      <option value="live">Live (real payments)</option>
                      <option value="sandbox">Sandbox (testing)</option>
                    </Select>
                  )}
                </Field>
              )}
              <div className="flex flex-wrap gap-2">
                <Button onClick={connect} loading={busy} disabled={!filled}>
                  {account ? 'Save new key' : `Connect ${meta.name}`}
                </Button>
                {account && (
                  <Button variant="outline" onClick={() => setEditing(false)}>
                    Cancel
                  </Button>
                )}
              </div>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <ShieldCheck className="size-3.5" /> We check the key with {meta.name}, then encrypt
                it.
              </p>
            </div>
          )
        )}
      </CardContent>
      <ConfirmDialog
        open={remove}
        onClose={() => setRemove(false)}
        onConfirm={async () => {
          await api.del(`/w/${workspace.id}/payments/accounts/${provider}`);
          setRemove(false);
          refresh();
          toast.success(`${meta.name} disconnected`);
        }}
        destructive
        title={`Disconnect ${meta.name}?`}
        description="New checkouts will use another connected provider (or the demo page). Past payments stay recorded."
        confirmLabel="Disconnect"
      />
    </Card>
  );
}
