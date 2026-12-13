import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, RefreshCw, Users } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';

const DIRECTIONS = {
  both: 'Both ways',
  pull: 'Only from HubSpot to here',
  push: 'Only from here to HubSpot',
};

/** HubSpot two-way contact sync (D-125). */
export default function HubspotCard({ workspace, data }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const i = data?.integration;
  const refresh = () => qc.invalidateQueries({ queryKey: ['integrations', workspace.id] });

  // Back from HubSpot's consent screen: ?hubspot=connected|cancelled|error:…
  useEffect(() => {
    const r = params.get('hubspot');
    if (!r) return;
    if (r === 'connected') toast.success('HubSpot connected. Your contacts are syncing now.');
    else if (r === 'cancelled') toast.message('HubSpot wasn’t connected.');
    else toast.error(r.replace(/^error:/, '') || 'HubSpot couldn’t be connected.');
    params.delete('hubspot');
    setParams(params, { replace: true });
  }, [params, setParams]);

  const run = async (key, fn, msg) => {
    setBusy(key);
    try {
      const r = await fn();
      if (msg) toast.success(msg);
      refresh();
      return r;
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };
  const base = `/w/${workspace.id}/integrations/hubspot`;
  const connect = async (demo) => {
    const r = await run(demo ? 'demo' : 'connect', () => api.post(`${base}/connect`, { demo }));
    if (r?.url) window.location.assign(r.url);
    else if (r?.integration) toast.success('Demo HubSpot connected');
  };

  return (
    <Card id="hubspot">
      <CardHeader className="flex-row items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-orange-500/12 text-orange-700 dark:text-orange-300">
          <Users className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle>HubSpot</CardTitle>
          <CardDescription>
            Keep contacts in step: new leads from chats, calls and forms go to HubSpot, and HubSpot
            contacts show up here.
          </CardDescription>
        </div>
        {i && (
          <Badge variant={i.status === 'connected' ? 'success' : 'danger'} className="shrink-0">
            {i.demo ? 'Demo account' : i.status === 'connected' ? 'Connected' : 'Needs attention'}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!i ? (
          <>
            {!data?.available && (
              <Alert title="HubSpot isn’t switched on for this platform yet.">
                {data?.demo
                  ? 'You can try it with a demo account in the meantime.'
                  : 'Ask the platform admin to set it up.'}
              </Alert>
            )}
            <div className="flex flex-wrap gap-2">
              {data?.available && (
                <Button onClick={() => connect(false)} loading={busy === 'connect'}>
                  Connect HubSpot
                </Button>
              )}
              {data?.demo && (
                <Button
                  variant={data?.available ? 'outline' : 'default'}
                  onClick={() => connect(true)}
                  loading={busy === 'demo'}
                >
                  Try with a demo account
                </Button>
              )}
            </div>
          </>
        ) : (
          <>
            {i.status === 'error' && i.lastError && <Alert variant="danger" title={i.lastError} />}
            <div className="space-y-1 text-sm">
              {i.lastRun ? (
                <p>
                  <CheckCircle2 className="mr-1 inline size-4 text-success" /> Last sync{' '}
                  {timeAgo(i.lastRun.at)}: {i.lastRun.created} new here, {i.lastRun.updated}{' '}
                  updated, {i.lastRun.pushed} sent to HubSpot.
                </p>
              ) : (
                <p className="text-muted-foreground">The first sync is running…</p>
              )}
              <p className="text-muted-foreground">
                In total: {i.totals.pulled} contacts brought in, {i.totals.pushed} sent.
                {i.hubId && !i.demo && ` HubSpot account ${i.hubId}.`}
              </p>
            </div>
            <Field label="Sync direction" hint="Contacts are matched by email, then phone.">
              {(a) => (
                <Select
                  {...a}
                  className="sm:max-w-xs"
                  value={i.direction}
                  disabled={busy === 'dir'}
                  onChange={(e) =>
                    run('dir', () => api.patch(base, { direction: e.target.value }), 'Saved')
                  }
                >
                  {Object.entries(DIRECTIONS).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                onClick={() =>
                  run(
                    'sync',
                    () => api.post(`${base}/sync`, {}),
                    'Syncing now. Refresh in a minute.',
                  )
                }
                loading={busy === 'sync'}
              >
                <RefreshCw className="size-4" /> Sync now
              </Button>
              {i.status === 'error' && data.available && !i.demo && (
                <Button onClick={() => connect(false)} loading={busy === 'connect'}>
                  Connect again
                </Button>
              )}
              <Button variant="ghost" onClick={() => setConfirm(true)}>
                Disconnect
              </Button>
            </div>
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Disconnect HubSpot?"
        description="Syncing stops. Contacts already copied stay where they are, here and in HubSpot."
        confirmLabel="Disconnect"
        destructive
        onConfirm={async () => {
          await run('off', () => api.del(base), 'HubSpot disconnected');
          setConfirm(false);
        }}
      />
    </Card>
  );
}
