import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BellRing, Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import {
  currentSubscription,
  disablePush,
  enablePush,
  needsHomeScreen,
  permissionState,
  pushSupported,
} from '@/lib/push';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, Skeleton } from '@/components/ui/misc';
import BillingAlertsCard from './BillingAlertsCard';
import MyPaymentCallsCard from './MyPaymentCallsCard';

const CH = { in_app: 'In app', email: 'Email', push: 'Push' };

export default function NotificationSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['notification-prefs', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/notification-prefs`),
  });
  const [prefs, setPrefs] = useState(null);
  const [saving, setSaving] = useState(false);
  const [device, setDevice] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data && !prefs) setPrefs(q.data.prefs);
  }, [q.data, prefs]);
  const [permission, setPermission] = useState(permissionState());
  const [pushError, setPushError] = useState(null);
  useEffect(() => {
    // Already allowed in the browser: (re)connect this device silently instead of asking again.
    (async () => {
      try {
        if (permissionState() === 'granted') {
          const sub = await enablePush({ prompt: false });
          setDevice(Boolean(sub));
          qc.invalidateQueries({ queryKey: key });
        } else setDevice(Boolean(await currentSubscription()));
      } catch (err) {
        setPushError(err.message);
        setDevice(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.put(`/w/${workspace.id}/notification-prefs`, { prefs });
      setPrefs(r.prefs);
      toast.success('Notification settings saved');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const togglePush = async () => {
    setBusy(true);
    setPushError(null);
    try {
      if (device) await disablePush();
      else await enablePush();
      setDevice(!device);
      setPermission(permissionState());
      qc.invalidateQueries({ queryKey: key });
      toast.success(
        device ? 'Push turned off on this device' : 'Push notifications are on for this device',
      );
    } catch (err) {
      setPermission(permissionState());
      setPushError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <CardHeader className="flex-row items-start gap-4">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <Smartphone className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <CardTitle>Push notifications on this device</CardTitle>
            <CardDescription>
              Get alerts on your phone or computer even when the dashboard is closed or you’re
              logged out, such as the moment a customer pays. Android: turn it on here in Chrome.
              iPhone: tap Share → “Add to Home Screen”, open the dashboard from that icon, then turn
              it on there.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {!pushSupported() ? (
            <Alert
              variant="warning"
              title={
                needsHomeScreen()
                  ? 'On iPhone, add the dashboard to your Home Screen first'
                  : 'This browser doesn’t support push notifications.'
              }
            >
              {needsHomeScreen() &&
                'Tap Share → “Add to Home Screen”, open the dashboard from that icon, then come back to this page.'}
            </Alert>
          ) : (
            <div className="space-y-3">
              <p className="text-sm" data-testid="push-status">
                {device === null
                  ? 'Checking this device…'
                  : device
                    ? 'On: this device gets alerts, even when the dashboard is closed.'
                    : permission === 'denied'
                      ? 'Blocked: your browser blocks notifications from this site.'
                      : permission === 'granted'
                        ? 'Your browser allows notifications, but this device isn’t connected yet.'
                        : 'Off on this device.'}
              </p>
              {pushError && <Alert variant="warning">{pushError}</Alert>}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  onClick={togglePush}
                  loading={busy}
                  variant={device ? 'outline' : 'default'}
                >
                  <BellRing className="size-4" />{' '}
                  {device
                    ? 'Turn off on this device'
                    : permission === 'granted'
                      ? 'Connect this device'
                      : 'Turn on push notifications'}
                </Button>
                {q.data && (
                  <span className="text-sm text-muted-foreground">
                    {q.data.pushDevices} device{q.data.pushDevices === 1 ? '' : 's'} signed up
                  </span>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      <MyPaymentCallsCard />
      <BillingAlertsCard workspaceId={workspace.id} />
      <Card>
        <CardHeader>
          <CardTitle>What to tell you about</CardTitle>
          <CardDescription>
            Your choices for {workspace.name}. Each teammate sets their own.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!prefs ? (
            <Skeleton className="h-64" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-4 font-medium">Event</th>
                    {q.data.channels.map((c) => (
                      <th key={c} className="px-3 py-2 text-center font-medium">
                        {CH[c]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {q.data.events.map((e) => (
                    <tr key={e.key}>
                      <td className="py-2.5 pr-4">{e.label}</td>
                      {q.data.channels.map((c) => (
                        <td key={c} className="px-3 py-2.5 text-center">
                          <input
                            type="checkbox"
                            className="size-4 accent-[var(--color-primary)]"
                            aria-label={`${e.label}: ${CH[c]}`}
                            checked={prefs[e.key][c]}
                            onChange={(ev) =>
                              setPrefs({
                                ...prefs,
                                [e.key]: { ...prefs[e.key], [c]: ev.target.checked },
                              })
                            }
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
        <CardFooter>
          <Button onClick={save} loading={saving} disabled={!prefs}>
            Save
          </Button>
        </CardFooter>
      </Card>
    </>
  );
}
