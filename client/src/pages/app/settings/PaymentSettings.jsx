import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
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
};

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
      ? ['stripe', 'paystack', 'flutterwave']
      : ['paystack', 'flutterwave', 'stripe'];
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
  const [key, setKey] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [remove, setRemove] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['payment-accounts', workspace.id] });
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.put(`/w/${workspace.id}/payments/accounts/${provider}`, {
        secretKey: key.trim(),
      });
      toast.success(`${meta.name} connected${r.account.testMode ? ' (test mode)' : ''}`);
      setKey('');
      setEditing(false);
      refresh();
    } catch (err) {
      setError(err.fields?.secretKey ?? err.message);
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
              <Field
                label={meta.keyLabel}
                hint={`Find it in ${meta.where}. Use a test key first if you like.`}
                error={error}
              >
                {(a) => (
                  <Input
                    {...a}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={meta.placeholder}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                )}
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button onClick={connect} loading={busy} disabled={!key.trim()}>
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
