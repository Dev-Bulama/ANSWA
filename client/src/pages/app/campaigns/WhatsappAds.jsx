import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CheckCircle2,
  Circle,
  Loader2,
  Lock,
  Megaphone,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';
import { loadFacebookSdk } from '../channels/ConnectDialog';
import { CampaignTabs } from './common';

const n = (v) => Number(v ?? 0).toLocaleString('en');
const NO_CENTS = ['JPY', 'KRW', 'CLP', 'VND', 'PYG', 'ISK', 'HUF', 'TWD', 'COP', 'IDR'];
const offset = (cur) => (NO_CENTS.includes(cur) ? 1 : 100);

export const AD_STATUS = {
  setting_up: ['default', 'Setting up'],
  in_review: ['warning', 'Facebook is reviewing'],
  active: ['success', 'Live'],
  paused: ['warning', 'Paused'],
  finished: ['secondary', 'Finished'],
  rejected: ['danger', 'Not approved'],
  failed: ['danger', 'Couldn’t launch'],
};
function AdStatus({ value }) {
  const [v, l] = AD_STATUS[value] ?? ['secondary', value];
  return <Badge variant={v}>{l}</Badge>;
}

/** Facebook login with the ads permissions; resolves with the body for POST /ads/connect. */
async function facebookLogin(login) {
  const FB = await loadFacebookSdk(login);
  return new Promise((resolve, reject) => {
    FB.login(
      (resp) => {
        const auth = resp?.authResponse;
        if (!auth?.code && !auth?.accessToken)
          reject(new Error('Facebook login wasn’t finished. Try again when you’re ready.'));
        else resolve(auth.code ? { code: auth.code } : { accessToken: auth.accessToken });
      },
      login.configId
        ? { config_id: login.configId, response_type: 'code', override_default_response_type: true }
        : { scope: login.scopes.join(','), return_scopes: true },
    );
  });
}

function StepList({ steps }) {
  return (
    <ol className="space-y-2">
      {steps.map((s) => (
        <li key={s.key} className="flex items-start gap-3 text-sm">
          {s.state === 'done' ? (
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
          ) : s.state === 'running' ? (
            <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden />
          ) : s.state === 'failed' ? (
            <XCircle className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
          ) : (
            <Circle className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <div className="min-w-0">
            <p className="font-medium">{s.label}</p>
            {s.note && <p className="break-words text-muted-foreground">{s.note}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The one button, with what it will spend in plain sight. */
function OneClickCard({ status, busy, onGo }) {
  const { workspace } = useWorkspace();
  const b = status.budget;
  const [edit, setEdit] = useState(false);
  const [daily, setDaily] = useState(String(b.daily / offset(b.currency)));
  const [days, setDays] = useState(String(b.days));
  const [productId, setProductId] = useState('');
  const products = useQuery({
    queryKey: ['products', workspace.id, 'ads'],
    queryFn: () => api.get(`/w/${workspace.id}/products?status=active`),
    enabled: edit,
  });
  const dailyMinor = Math.round(Number(daily || 0) * offset(b.currency));
  const total = dailyMinor * Number(days || 0);
  const money = (v) => formatMoney(v, b.currency);
  const full = status.plan.limit != null && status.plan.running >= status.plan.limit;
  return (
    <Card className="border-primary/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="size-5 text-primary" /> Get customers on WhatsApp with one click
        </CardTitle>
        <CardDescription>
          The AI picks what to promote, writes the ad, makes the picture, chooses who sees it and
          launches it on Facebook and Instagram. People tap <strong>Send WhatsApp message</strong>{' '}
          and your AI answers them straight away.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
          Spends at most <strong>{money(total)}</strong> ({money(dailyMinor)} a day for {days} days)
          from your own Facebook ad account. Facebook bills you directly: we take nothing.
          {!edit && (
            <button
              type="button"
              className="ml-2 font-medium text-primary underline-offset-2 hover:underline"
              onClick={() => setEdit(true)}
            >
              Change
            </button>
          )}
        </div>
        {edit && (
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <Field label={`Daily budget (${b.currency})`} hint={`At least ${money(b.min)}`}>
              {(a) => (
                <Input
                  {...a}
                  inputMode="decimal"
                  value={daily}
                  onChange={(e) => setDaily(e.target.value.replace(/[^\d.]/g, ''))}
                />
              )}
            </Field>
            <Field label="Days" hint="1 to 30">
              {(a) => (
                <Input
                  {...a}
                  inputMode="numeric"
                  value={days}
                  onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
                />
              )}
            </Field>
            <Field label="What to promote">
              {(a) => (
                <Select {...a} value={productId} onChange={(e) => setProductId(e.target.value)}>
                  <option value="">Let the AI choose</option>
                  {(products.data?.products ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        )}
        {!status.whatsapp && (
          <Alert variant="warning" title="Connect WhatsApp first">
            The ad opens a chat with your WhatsApp number.{' '}
            <Link className="font-medium underline" to={wsPath(workspace, 'channels')}>
              Connect it in Channels
            </Link>
            .
          </Alert>
        )}
        {full && (
          <Alert variant="info" title="Your plan’s ads are all running">
            Your plan runs {n(status.plan.limit)} WhatsApp {status.plan.limit === 1 ? 'ad' : 'ads'}{' '}
            at once. Stop one, or upgrade for more.
          </Alert>
        )}
        <Button
          size="lg"
          className="w-full sm:w-auto"
          loading={busy}
          disabled={!status.whatsapp}
          onClick={() =>
            onGo({
              dailyBudget: dailyMinor,
              days: Number(days),
              ...(productId ? { productId } : {}),
            })
          }
        >
          <Megaphone className="size-4" /> Create my WhatsApp ad
        </Button>
        {!status.connected && (
          <p className="text-xs text-muted-foreground">
            First time: Facebook asks you to log in once and allow ads. Then the AI does the rest.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }) {
  return (
    <div className="min-w-0 rounded-lg border border-border p-2.5">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="truncate text-base font-semibold">{value}</p>
    </div>
  );
}

function CampaignCard({ c, open, onToggle }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [confirmStop, setConfirmStop] = useState(false);
  const money = (v) => formatMoney(v, c.currency);
  const detail = useQuery({
    queryKey: ['ads', workspace.id, c.id],
    queryFn: () => api.get(`/w/${workspace.id}/ads/${c.id}`),
    enabled: open,
  });
  const act = useMutation({
    mutationFn: (action) => api.post(`/w/${workspace.id}/ads/${c.id}/${action}`),
    onSuccess: () => {
      setConfirmStop(false);
      qc.invalidateQueries({ queryKey: ['ads', workspace.id] });
    },
    onError: (e) => toast.error(e.message),
  });
  const refresh = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/ads/${c.id}/refresh`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ads', workspace.id] }),
    onError: (e) => toast.error(e.message),
  });
  const r = c.results ?? {};
  const spentShare = c.totalBudget ? Math.min(100, (c.spend / c.totalBudget) * 100) : 0;
  const d = detail.data?.campaign;
  return (
    <Card>
      <CardContent className="space-y-3 pt-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="break-words font-semibold">{c.name}</p>
            <p className="text-xs text-muted-foreground">
              {c.audience?.label ?? 'Setting up'}
              {c.demo ? ' · Demo' : ''}
            </p>
          </div>
          <AdStatus value={c.status} />
        </div>
        {c.status === 'setting_up' || c.status === 'failed' ? (
          <StepList steps={c.steps} />
        ) : (
          <>
            <div>
              <div className="mb-1 flex justify-between text-xs text-muted-foreground">
                <span>Spent {money(c.spend)}</span>
                <span>Most it can spend: {money(c.totalBudget)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary" style={{ width: `${spentShare}%` }} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="WhatsApp chats" value={n(r.chats)} />
              <Metric label="Cost per chat" value={r.costPerChat ? money(r.costPerChat) : '—'} />
              <Metric label="Orders" value={n(r.orders)} />
              <Metric
                label="Sales"
                value={`${money(r.revenue)}${r.returnOnSpend ? ` · ${r.returnOnSpend}×` : ''}`}
              />
            </div>
          </>
        )}
        {c.lastError && (
          <Alert variant="danger" title="Facebook said no">
            {c.lastError}
          </Alert>
        )}
        {c.status === 'rejected' && c.reviewNote && (
          <Alert variant="warning" title="Why Facebook didn’t approve it">
            {c.reviewNote}
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          {c.status !== 'setting_up' && c.status !== 'failed' && (
            <Button size="sm" variant="outline" onClick={onToggle}>
              {open ? 'Hide versions' : 'See the ad'}
            </Button>
          )}
          {['in_review', 'active'].includes(c.status) && (
            <Button size="sm" variant="outline" onClick={() => act.mutate('pause')}>
              <Pause className="size-4" /> Pause
            </Button>
          )}
          {c.status === 'paused' && (
            <Button size="sm" variant="outline" onClick={() => act.mutate('resume')}>
              <Play className="size-4" /> Resume
            </Button>
          )}
          {['in_review', 'active', 'paused'].includes(c.status) && (
            <>
              <Button size="sm" variant="outline" onClick={() => setConfirmStop(true)}>
                <Square className="size-4" /> Stop
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={refresh.isPending}
                onClick={() => refresh.mutate()}
              >
                <RefreshCw className="size-4" /> Update results
              </Button>
            </>
          )}
        </div>
        {open && (
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            {detail.isLoading && <Skeleton className="h-40" />}
            {(d?.versions ?? []).map((v) => (
              <div key={v.id} className="min-w-0 overflow-hidden rounded-lg border border-border">
                {v.image && (
                  <img src={v.image} alt="" className="aspect-square w-full object-cover" />
                )}
                <div className="space-y-1 p-3 text-sm">
                  <p className="font-semibold">{v.headline}</p>
                  <p className="text-muted-foreground">{v.body}</p>
                  <p className="flex items-center gap-1 pt-1 text-xs text-success">
                    <MessageCircle className="size-3.5" /> Send WhatsApp message
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {money(v.spend)} · {n(v.conversations)} chats
                  </p>
                  {v.pausedReason && <p className="text-xs text-warning">{v.pausedReason}</p>}
                  {v.reviewNote && <p className="text-xs text-danger">{v.reviewNote}</p>}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirmStop}
        onClose={() => setConfirmStop(false)}
        onConfirm={() => act.mutate('stop')}
        loading={act.isPending}
        destructive
        title="Stop this ad?"
        description="It stops on Facebook and Instagram straight away and can’t be restarted. Chats and sales stay in your report."
        confirmLabel="Stop the ad"
      />
    </Card>
  );
}

/** Plans without WhatsApp ads (D-225): what they'd get, and the way to Growth. */
function LockedCard() {
  const { workspace } = useWorkspace();
  return (
    <Card className="border-primary/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Lock className="size-5 text-primary" /> WhatsApp ads are on the Growth plan
        </CardTitle>
        <CardDescription>
          Upgrade and the AI runs Facebook and Instagram ads for you that open a WhatsApp chat with
          your business. Your AI answers every chat and you see what each ad brought in.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="grid gap-2 text-sm sm:grid-cols-2">
          {[
            'The AI picks what to promote and writes the ad',
            'It makes the picture and chooses who sees it',
            'Three versions, with the costly ones paused',
            'Spend, reach, chats, sales and cost per chat',
          ].map((t) => (
            <li key={t} className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              <span>{t}</span>
            </li>
          ))}
        </ul>
        <Link
          to={wsPath(workspace, 'billing/plans')}
          className={buttonVariants({ size: 'lg', className: 'w-full sm:w-auto' })}
        >
          See the Growth plan
        </Link>
      </CardContent>
    </Card>
  );
}

/** Click-to-WhatsApp ads set up end to end by the AI (D-216). */
export default function WhatsappAds() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [openId, setOpenId] = useState(params.get('ad'));
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ['ads', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/ads`),
    refetchInterval: (query) =>
      query.state.data?.campaigns?.some((c) => c.status === 'setting_up') ? 3000 : false,
  });
  const disconnect = useMutation({
    mutationFn: () => api.delete(`/w/${workspace.id}/ads/connect`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ads', workspace.id] }),
  });

  const go = async (body) => {
    const status = q.data.status;
    setBusy(true);
    try {
      if (!status.connected) {
        const login = status.login
          ? await facebookLogin(status.login)
          : status.demo
            ? { demo: true }
            : null;
        if (!login) {
          toast.error('Facebook ads aren’t set up on this platform yet. Ask the platform admin.');
          return;
        }
        await api.post(`/w/${workspace.id}/ads/connect`, login);
      }
      const r = await api.post(`/w/${workspace.id}/ads/one-click`, body);
      toast.success('The AI is setting up your ad');
      setOpenId(null);
      await qc.invalidateQueries({ queryKey: ['ads', workspace.id] });
      return r;
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="WhatsApp ads"
        description="Facebook and Instagram ads that open a WhatsApp chat with you. Your AI answers every chat."
      />
      <CampaignTabs />
      {q.isLoading ? (
        <Skeleton className="h-64" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-4">
            {q.data.status.plan.limit === 0 ? (
              <LockedCard />
            ) : (
              <OneClickCard status={q.data.status} busy={busy} onGo={go} />
            )}
            {q.data.campaigns.map((c) => (
              <CampaignCard
                key={c.id}
                c={c}
                open={openId === c.id}
                onToggle={() => setOpenId(openId === c.id ? null : c.id)}
              />
            ))}
          </div>
          <div className="min-w-0 space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Connected</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>
                  <span className="text-muted-foreground">Facebook ad account: </span>
                  {q.data.status.connected?.adAccount?.name ?? 'Not connected'}
                </p>
                <p>
                  <span className="text-muted-foreground">Facebook Page: </span>
                  {q.data.status.connected?.page?.name ?? '—'}
                </p>
                <p className="break-all">
                  <span className="text-muted-foreground">WhatsApp: </span>
                  {q.data.status.whatsapp?.number ?? 'Not connected'}
                </p>
                {q.data.status.connected && (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={disconnect.isPending}
                    onClick={() => disconnect.mutate()}
                  >
                    Disconnect Facebook
                  </Button>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>How it works</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="list-disc space-y-2 pl-4 text-sm text-muted-foreground">
                  <li>Facebook reviews every ad, usually within a few hours.</li>
                  <li>
                    Chats that start from an ad are free on WhatsApp for up to 7 days (phone app
                    users), so the AI can follow up at no message cost.
                  </li>
                  <li>
                    The AI shows three versions and pauses the ones that bring chats at a much
                    higher cost.
                  </li>
                  <li>Orders from people who came from the ad are counted as its sales.</li>
                </ul>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
