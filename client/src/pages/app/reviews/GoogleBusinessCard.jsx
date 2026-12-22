import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Clock, MapPin, Megaphone, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';

const DAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const dayLabel = (d) => d.charAt(0) + d.slice(1, 3).toLowerCase();

function PostDialog({ workspace, onClose }) {
  const [f, setF] = useState({ summary: '', url: '', imageUrl: '' });
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post(`/w/${workspace.id}/reviews/google/posts`, {
        summary: f.summary,
        url: f.url || null,
        imageUrl: f.imageUrl || null,
      });
      toast.success('Posted on your Google listing.');
      onClose();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Post an update on Google"
      description="Shows on your Google listing in Search and Maps: offers, news, new products."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={f.summary.trim().length < 3}>
            Post to Google
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="What’s new?">
          {(p) => (
            <Textarea
              {...p}
              rows={4}
              maxLength={1500}
              value={f.summary}
              onChange={(e) => setF({ ...f, summary: e.target.value })}
              placeholder="This weekend only: free delivery on orders above ₦10,000."
            />
          )}
        </Field>
        <Field label="Link" optional>
          {(p) => (
            <Input
              {...p}
              type="url"
              value={f.url}
              onChange={(e) => setF({ ...f, url: e.target.value })}
              placeholder="https://"
            />
          )}
        </Field>
        <Field label="Photo link" optional hint="A public image link, e.g. from Content Studio.">
          {(p) => (
            <Input
              {...p}
              type="url"
              value={f.imageUrl}
              onChange={(e) => setF({ ...f, imageUrl: e.target.value })}
              placeholder="https://"
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function HoursDialog({ workspace, hours, onClose, onSaved }) {
  const [rows, setRows] = useState(() =>
    DAYS.map((day) => {
      const p = hours.find((h) => h.day === day);
      return { day, open: Boolean(p), from: p?.open ?? '09:00', to: p?.close ?? '18:00' };
    }),
  );
  const [busy, setBusy] = useState(false);
  const set = (i, patch) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const submit = async () => {
    setBusy(true);
    try {
      const res = await api.put(`/w/${workspace.id}/reviews/google/hours`, {
        periods: rows.filter((r) => r.open).map((r) => ({ day: r.day, open: r.from, close: r.to })),
      });
      toast.success('Opening hours updated on Google.');
      onSaved(res);
      onClose();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Opening hours on Google"
      description="What customers see on Google Search and Maps."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy}>
            Save on Google
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div
            key={r.day}
            className="grid grid-cols-[3rem_auto_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2"
          >
            <span className="text-sm font-medium">{dayLabel(r.day)}</span>
            <Switch
              checked={r.open}
              onChange={(v) => set(i, { open: v })}
              label={`Open on ${dayLabel(r.day)}`}
            />
            {r.open ? (
              <>
                <Input
                  type="time"
                  aria-label={`${dayLabel(r.day)} opens`}
                  value={r.from}
                  onChange={(e) => set(i, { from: e.target.value })}
                />
                <Input
                  type="time"
                  aria-label={`${dayLabel(r.day)} closes`}
                  value={r.to}
                  onChange={(e) => set(i, { to: e.target.value })}
                />
              </>
            ) : (
              <span className="col-span-2 text-sm text-muted-foreground">Closed</span>
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}

/** Google Business Profile: reviews in, AI replies out, posts and hours (D-134). */
/** Reviews that were already on Google without a reply (D-186): answer them in one go. */
function AnswerOlder({ workspace, data, integration, onDone }) {
  const [min, setMin] = useState(integration.autoReplyMin ?? 4);
  const [busy, setBusy] = useState(false);
  const by = data.unanswered.byRating ?? {};
  const count = Object.entries(by)
    .filter(([r]) => Number(r) >= min)
    .reduce((a, [, n]) => a + n, 0);
  const low = Object.entries(by)
    .filter(([r]) => Number(r) <= 2)
    .reduce((a, [, n]) => a + n, 0);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/reviews/google/answer-existing`, {
        minRating: min,
      });
      toast.success(
        r.queued
          ? `Answering ${r.queued} review${r.queued === 1 ? '' : 's'} on Google. You’ll get a notification when it’s done.`
          : 'Nothing to answer at that rating.',
      );
      onDone?.();
    } catch (err) {
      if (err?.code !== 'PLAN_LIMIT') toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <p className="text-sm font-medium">
        {data.unanswered.total} review{data.unanswered.total === 1 ? '' : 's'} on Google have no
        reply yet
      </p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Answer</span>
        <Select
          aria-label="Which older reviews to answer"
          className="w-auto"
          value={min}
          onChange={(e) => setMin(Number(e.target.value))}
        >
          <option value={5}>5★ reviews</option>
          <option value={4}>4★ and 5★</option>
          <option value={3}>3★ and up</option>
          <option value={1}>every review</option>
        </Select>
        <Button size="sm" loading={busy} disabled={!count} onClick={go}>
          Answer {count} now
        </Button>
      </div>
      {low ? (
        <p className="text-xs text-muted-foreground">
          {low} low rating{low === 1 ? '' : 's'} (1–2★): check and post those yourself from the list
          below. A calm, personal reply shows other customers you care.
        </p>
      ) : null}
    </div>
  );
}

export default function GoogleBusinessCard({ workspace }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(null);
  const [dialog, setDialog] = useState(null);
  const key = ['reviews-google', workspace.id];
  // Checks run in the background: poll until the check we asked for (or the first one) has finished.
  const [waitFrom, setWaitFrom] = useState(null);
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/reviews/google`),
    refetchInterval: (query) => {
      const g = query.state.data?.integration;
      if (!g) return false;
      return !g.lastSyncedAt || (waitFrom && Date.now() - waitFrom < 60000) ? 2000 : false;
    },
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['reviews', workspace.id] });
  };
  const synced = q.data?.integration?.lastSyncedAt ?? null;
  const lastSeen = useRef(synced);
  useEffect(() => {
    if (synced === lastSeen.current) return;
    lastSeen.current = synced;
    setWaitFrom(null);
    qc.invalidateQueries({ queryKey: ['reviews', workspace.id] });
  }, [synced, qc, workspace.id]);

  // Back from Google's consent screen: ?google=connected|cancelled|error:…
  useEffect(() => {
    const r = params.get('google');
    if (!r) return;
    if (r === 'connected') toast.success('Google connected. Your reviews are coming in now.');
    else if (r === 'cancelled') toast.message('Google wasn’t connected.');
    else toast.error(r.replace(/^error:/, '') || 'Google couldn’t be connected.');
    params.delete('google');
    setParams(params, { replace: true });
  }, [params, setParams]);

  const run = async (name, fn, msg) => {
    setBusy(name);
    try {
      const res = await fn();
      if (msg) toast.success(msg);
      refresh();
      return res;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  const d = q.data;
  const i = d?.integration;
  if (!d) return null;
  return (
    <Card className="min-w-0" data-tour="google-business">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">Google Business Profile</CardTitle>
          {i ? (
            <Badge variant={i.status === 'error' ? 'destructive' : 'success'}>
              {i.status === 'error' ? 'Needs attention' : 'Connected'}
            </Badge>
          ) : null}
          {i?.demo ? <Badge variant="secondary">Demo</Badge> : null}
        </div>
        <CardDescription>
          Your Google reviews arrive here with a reply already written. Good ones are answered on
          Google automatically; you check the rest. Post updates and fix your hours too.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!i ? (
          <div className="flex flex-wrap gap-2">
            {d.available ? (
              <Button
                loading={busy === 'connect'}
                onClick={() =>
                  run('connect', async () => {
                    const r = await api.post(`/w/${workspace.id}/reviews/google/connect`);
                    window.location.assign(r.url);
                  })
                }
              >
                Connect Google
              </Button>
            ) : null}
            {d.demo ? (
              <Button
                variant={d.available ? 'outline' : 'default'}
                loading={busy === 'demo'}
                onClick={() =>
                  run(
                    'demo',
                    () => api.post(`/w/${workspace.id}/reviews/google/demo`),
                    'Demo Google listing connected.',
                  )
                }
              >
                Try with a demo listing
              </Button>
            ) : null}
            {!d.available && !d.demo ? (
              <p className="text-sm text-muted-foreground">
                Not available yet: the platform admin needs to set up Google first.
              </p>
            ) : null}
          </div>
        ) : (
          <>
            {i.lastError ? <Alert variant="warning">{i.lastError}</Alert> : null}
            {i.locations.length > 1 || !i.location ? (
              <Field label="Which location?">
                {(p) => (
                  <Select
                    {...p}
                    value={i.location?.name ?? ''}
                    onChange={(e) =>
                      run('loc', () =>
                        api.patch(`/w/${workspace.id}/reviews/google`, {
                          location: e.target.value,
                        }),
                      )
                    }
                  >
                    <option value="" disabled>
                      Choose…
                    </option>
                    {i.locations.map((l) => (
                      <option key={l.name} value={l.name}>
                        {l.title}
                        {l.address ? ` · ${l.address}` : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            ) : (
              <p className="flex min-w-0 items-center gap-1.5 text-sm">
                <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate">
                  <span className="font-medium">{i.location.title}</span>
                  {i.location.address ? ` · ${i.location.address}` : ''}
                </span>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              <label className="flex items-center gap-2">
                <Switch
                  checked={i.autoReply}
                  label="Reply automatically"
                  onChange={(v) =>
                    run('auto', () =>
                      api.patch(`/w/${workspace.id}/reviews/google`, { autoReply: v }),
                    )
                  }
                />
                Reply automatically to
              </label>
              <Select
                aria-label="Lowest rating answered automatically"
                className="w-auto"
                value={i.autoReplyMin}
                disabled={!i.autoReply}
                onChange={(e) =>
                  run('min', () =>
                    api.patch(`/w/${workspace.id}/reviews/google`, {
                      autoReplyMin: Number(e.target.value),
                    }),
                  )
                }
              >
                <option value={5}>5★ reviews</option>
                <option value={4}>4★ and 5★</option>
                <option value={3}>3★ and up</option>
                <option value={1}>every review</option>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              {i.totals.imported} reviews imported · {i.totals.replied} answered automatically ·{' '}
              {i.lastSyncedAt ? `checked ${timeAgo(i.lastSyncedAt)}` : 'checking now'}
            </p>
            {d.unanswered?.total ? (
              <AnswerOlder
                workspace={workspace}
                data={d}
                integration={i}
                onDone={() => q.refetch()}
              />
            ) : null}
            {d.replies?.max != null ? (
              d.replies.left === 0 ? (
                <Alert variant="warning" title="Google review replies used up this month">
                  Your plan includes {d.replies.max} AI replies to Google reviews a month. New
                  reviews still arrive with a reply drafted.{' '}
                  <Link className="underline" to={`/app/w/${workspace.id}/billing/plans`}>
                    Upgrade
                  </Link>{' '}
                  to keep answering them.
                </Alert>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {d.replies.used} of {d.replies.max} Google review replies used this month.
                </p>
              )
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                loading={busy === 'sync'}
                onClick={() =>
                  run(
                    'sync',
                    async () => {
                      await api.post(`/w/${workspace.id}/reviews/google/sync`);
                      setWaitFrom(Date.now());
                    },
                    'Checking Google for new reviews.',
                  )
                }
              >
                <RefreshCw className="size-4" /> Check now
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!i.location}
                onClick={() => setDialog('post')}
              >
                <Megaphone className="size-4" /> Post an update
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!i.location}
                onClick={() => setDialog('hours')}
              >
                <Clock className="size-4" /> Opening hours
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => setDialog('disconnect')}
              >
                Disconnect
              </Button>
            </div>
          </>
        )}
      </CardContent>
      {dialog === 'post' && <PostDialog workspace={workspace} onClose={() => setDialog(null)} />}
      {dialog === 'hours' && (
        <HoursDialog
          workspace={workspace}
          hours={i?.location?.hours ?? []}
          onClose={() => setDialog(null)}
          onSaved={refresh}
        />
      )}
      <ConfirmDialog
        open={dialog === 'disconnect'}
        onClose={() => setDialog(null)}
        title="Disconnect Google?"
        description="Reviews already imported stay here. New Google reviews stop arriving."
        confirmLabel="Disconnect"
        destructive
        onConfirm={() =>
          run(
            'disconnect',
            () => api.del(`/w/${workspace.id}/reviews/google`),
            'Disconnected.',
          ).then(() => setDialog(null))
        }
      />
    </Card>
  );
}
