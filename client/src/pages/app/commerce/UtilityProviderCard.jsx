import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/misc';
import UtilityImportDialog from './UtilityImportDialog';

/** Connect the business's own VTpass account for instant token/airtime/data delivery (D-110). */
export default function UtilityProviderCard({ workspace, canManage }) {
  const qc = useQueryClient();
  const key = ['commerce-utility', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/commerce/utility`),
  });
  const [form, setForm] = useState({ apiKey: '', publicKey: '', secretKey: '', sandbox: false });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filling, setFilling] = useState(false);
  const [errors, setErrors] = useState({});
  const [problem, setProblem] = useState(null);
  const p = q.data?.provider;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const connect = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setProblem(null);
    try {
      const r = await api.put(`/w/${workspace.id}/commerce/utility/provider`, form);
      qc.setQueryData(key, (old) => ({ ...old, provider: r.provider }));
      setOpen(false);
      setForm({ apiKey: '', publicKey: '', secretKey: '', sandbox: false });
      toast.success('VTpass connected. Loading your products…');
      setFilling(true);
    } catch (err) {
      setErrors(err.fields ?? {});
      // VTpass's reasons come with steps: keep them on screen, not in a toast that fades.
      if (!Object.keys(err.fields ?? {}).length) setProblem(err.message);
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    const r = await api.del(`/w/${workspace.id}/commerce/utility/provider`);
    qc.setQueryData(key, (old) => ({ ...old, provider: r.provider }));
    toast.success('Disconnected');
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Zap className="size-4 text-primary" /> Tokens, airtime &amp; data
        </CardTitle>
        <CardDescription>
          Connect your VTpass account and paid orders for electricity tokens, airtime, data and TV
          are delivered from your VTpass wallet instantly, 24/7. Without it, your team sends them
          from the order page.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {p?.connected ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant={p.status === 'connected' ? 'success' : 'danger'}>
              VTpass {p.status === 'connected' ? 'connected' : 'error'}
            </Badge>
            {p.sandbox && <Badge variant="secondary">Sandbox</Badge>}
            {p.balance != null && (
              <span className="text-muted-foreground">
                Wallet: ₦{Number(p.balance).toLocaleString()}
              </span>
            )}
            {canManage && (
              <Button variant="ghost" size="sm" className="text-danger" onClick={disconnect}>
                Disconnect
              </Button>
            )}
          </div>
        ) : null}
        {p?.connected && p.lastError ? (
          <p role="alert" className="text-sm text-danger">
            Last VTpass error: {p.lastError} Use “Change keys” to fix it.
          </p>
        ) : null}
        {!p?.connected && p?.demo && (
          <p className="text-xs text-muted-foreground">
            Demo Mode: automatic products deliver a sample token so you can try the flow.
          </p>
        )}
        {canManage && !open && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={p?.connected ? 'outline' : 'default'}
              onClick={() => setOpen(true)}
            >
              {p?.connected ? 'Change keys' : 'Connect VTpass'}
            </Button>
            {(p?.connected || p?.demo) && (
              <Button
                size="sm"
                variant={p?.connected ? 'default' : 'outline'}
                onClick={() => setFilling(true)}
              >
                Fill my products from {p?.connected ? 'VTpass' : 'sample plans'}
              </Button>
            )}
          </div>
        )}
        {open && (
          <form className="space-y-3" onSubmit={connect} noValidate>
            <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
              <li>In VTpass, open Profile → API Keys.</li>
              <li>
                Set <strong>API Authentication Type</strong> to “API Keys” (or “All”) and save.
              </li>
              <li>
                Copy the API key, then generate the public and secret key and copy both at once:
                VTpass shows them only once, and generating again cancels the old pair.
              </li>
            </ol>
            <p className="text-xs text-muted-foreground">
              Keys are encrypted and never shown again. We never ask for your VTpass password.
            </p>
            <Field label="API key" error={errors.apiKey}>
              {(a) => (
                <Input {...a} value={form.apiKey} onChange={set('apiKey')} autoComplete="off" />
              )}
            </Field>
            <Field label="Public key" error={errors.publicKey}>
              {(a) => (
                <Input
                  {...a}
                  value={form.publicKey}
                  onChange={set('publicKey')}
                  autoComplete="off"
                />
              )}
            </Field>
            <Field label="Secret key" error={errors.secretKey}>
              {(a) => (
                <Input
                  {...a}
                  type="password"
                  value={form.secretKey}
                  onChange={set('secretKey')}
                  autoComplete="off"
                />
              )}
            </Field>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm">Sandbox (test) keys</span>
              <Switch
                label="Sandbox keys"
                checked={form.sandbox}
                onChange={(on) => setForm((f) => ({ ...f, sandbox: on }))}
              />
            </div>
            {problem && (
              <p
                role="alert"
                className="rounded-md border border-danger/30 bg-danger/5 p-3 text-sm text-danger"
              >
                {problem}
              </p>
            )}
            <div className="flex gap-2">
              <Button type="submit" size="sm" loading={busy}>
                Check &amp; connect
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </div>
          </form>
        )}
      </CardContent>
      {filling && (
        <UtilityImportDialog
          workspace={workspace}
          open={filling}
          onClose={() => setFilling(false)}
        />
      )}
    </Card>
  );
}
