/**
 * AI phone calling (D-217): the "Activate phone calling with AI" button, its step-by-step dialog
 * (choose a path → only the missing details → prices and approval → live progress) and the card
 * that shows the lines, the call wallet and "Call with AI".
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Bot,
  Check,
  CircleDashed,
  Loader2,
  PhoneCall,
  PhoneOutgoing,
  Server,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { phone } from './common';

const money = (v, c) => (v == null ? '—' : formatMoney(v, c));

function StepIcon({ state }) {
  if (state === 'done') return <Check className="size-4 text-success" />;
  if (state === 'running') return <Loader2 className="size-4 animate-spin text-primary" />;
  if (state === 'failed') return <X className="size-4 text-danger" />;
  if (state === 'skipped') return <Check className="size-4 text-muted-foreground" />;
  return <CircleDashed className="size-4 text-muted-foreground" />;
}

function Checklist({ checks, workspace }) {
  return (
    <ul className="space-y-2">
      {checks.map((c) => (
        <li key={c.key} className="flex gap-2 text-sm">
          <span className="mt-0.5 shrink-0">
            {c.ok ? (
              <Check className="size-4 text-success" />
            ) : c.optional ? (
              <CircleDashed className="size-4 text-muted-foreground" />
            ) : (
              <AlertTriangle className="size-4 text-warning" />
            )}
          </span>
          <span className="min-w-0">
            <span className="font-medium">{c.label}</span>
            {!c.ok && (
              <span className="block text-muted-foreground">
                {c.fix}{' '}
                {c.link && (
                  <Link className="text-primary underline" to={wsPath(workspace.id, c.link)}>
                    Open
                  </Link>
                )}
              </span>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Progress({ activation }) {
  return (
    <div className="space-y-3">
      <ul className="space-y-2">
        {activation.steps.map((s) => (
          <li key={s.key} className="flex gap-2 text-sm">
            <span className="mt-0.5 shrink-0">
              <StepIcon state={s.state} />
            </span>
            <span className="min-w-0">
              <span className={s.state === 'waiting' ? 'text-muted-foreground' : 'font-medium'}>
                {s.label}
              </span>
              {s.note && <span className="block break-words text-muted-foreground">{s.note}</span>}
            </span>
          </li>
        ))}
      </ul>
      {activation.status === 'failed' && (
        <Alert variant="danger" title="Setup stopped">
          {activation.error} Nothing was charged for the parts that didn’t finish.
        </Alert>
      )}
      {activation.status === 'active' && (
        <Alert variant="success" title="Phone calling with AI is on">
          {activation.e164
            ? `Calls to ${phone(activation.e164)} are answered by your AI.`
            : 'Your AI answers calls on the new line.'}
        </Alert>
      )}
    </div>
  );
}

function Quote({ activation }) {
  const q = activation.quote ?? {};
  const c = q.currency;
  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1">
        {activation.e164 && (
          <>
            <dt className="text-muted-foreground">Number</dt>
            <dd className="font-medium tabular-nums">{phone(activation.e164)}</dd>
          </>
        )}
        {activation.provider && (
          <>
            <dt className="text-muted-foreground">Phone provider</dt>
            <dd>{activation.provider}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Number, per month</dt>
        <dd className="tabular-nums">{money(q.numberMonthly, c)}</dd>
        <dt className="text-muted-foreground">Answered calls, per minute</dt>
        <dd className="tabular-nums">{money(q.inbound, c)}</dd>
        <dt className="text-muted-foreground">Calls you make, per minute</dt>
        <dd className="tabular-nums">{money(q.outbound, c)}</dd>
        {q.charged && (
          <>
            <dt className="font-medium">Taken from your call wallet now</dt>
            <dd className="font-medium tabular-nums">{money(q.firstCharge, c)}</dd>
          </>
        )}
      </dl>
      {q.verification && <Alert title="Verification">{q.verification}</Alert>}
      {q.notes?.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          {q.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {activation.testNumber && (
        <p className="text-muted-foreground">
          We’ll ring {phone(activation.testNumber)} at the end so you can hear your AI.
        </p>
      )}
    </div>
  );
}

/** The step-by-step dialog behind "Activate phone calling with AI". */
export function ActivateDialog({ open, onClose, workspace, status }) {
  const qc = useQueryClient();
  const st = status;
  const [stage, setStage] = useState(
    st.activation && ['running', 'awaiting_approval'].includes(st.activation.status)
      ? 'progress'
      : 'mode',
  );
  const [mode, setMode] = useState(st.platform.free > 0 ? 'platform' : 'own');
  const [providerKey, setProviderKey] = useState('flynumber');
  const [form, setForm] = useState({
    providerName: '',
    e164: '',
    host: '',
    port: '',
    transport: 'udp',
    username: '',
    password: '',
    elevenlabsKey: '',
    testNumber: '',
  });
  const [needs, setNeeds] = useState([]);
  const [activationId, setActivationId] = useState(st.activation?.id ?? null);
  const [sipCheck, setSipCheck] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const prov = st.own.providers.find((p) => p.key === providerKey);

  const act = useQuery({
    queryKey: ['ai-phone-activation', workspace.id, activationId],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/ai-phone/${activationId}`),
    enabled: Boolean(activationId) && stage === 'progress',
    refetchInterval: (q) => (['running'].includes(q.state.data?.activation?.status) ? 1500 : false),
  });
  const activation = act.data?.activation ?? (stage === 'progress' ? st.activation : null);
  useEffect(() => {
    if (activation && ['active', 'failed'].includes(activation.status))
      qc.invalidateQueries({ queryKey: ['ai-phone', workspace.id] });
  }, [activation, qc, workspace.id]);

  const body = () => ({
    mode,
    ...(mode === 'own'
      ? {
          providerKey,
          providerName: providerKey === 'custom' ? form.providerName || undefined : undefined,
          e164: form.e164 || undefined,
          sip: {
            host: form.host || undefined,
            port: form.port ? Number(form.port) : undefined,
            transport: form.transport,
            username: form.username || undefined,
            password: form.password || undefined,
          },
        }
      : {}),
    elevenlabsKey: form.elevenlabsKey || undefined,
    testNumber: form.testNumber || undefined,
  });
  const plan = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/receptionist/ai-phone/plan`, body()),
    onSuccess: (r) => {
      setActivationId(r.activation.id);
      qc.setQueryData(['ai-phone-activation', workspace.id, r.activation.id], r);
      setStage('progress');
      setNeeds([]);
    },
    onError: (e) => {
      if (e.code === 'MISSING_INFO') setNeeds(e.details?.needs ?? []);
      toast.error(e.message);
    },
  });
  const approve = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/receptionist/ai-phone/${activationId}/approve`),
    onSuccess: (r) => qc.setQueryData(['ai-phone-activation', workspace.id, activationId], r),
    onError: (e) => toast.error(e.message),
  });
  const topUp = useMutation({
    mutationFn: (amount) => api.post(`/w/${workspace.id}/receptionist/wallet/top-up`, { amount }),
    onSuccess: (r) => {
      if (r.url) window.location.assign(r.url);
      else {
        toast.success('Wallet topped up');
        qc.invalidateQueries({ queryKey: ['ai-phone', workspace.id] });
      }
    },
    onError: (e) => toast.error(e.message),
  });
  const testSip = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/ai-phone/check-sip`, {
        host: form.host || prov?.defaults?.host,
        port: form.port ? Number(form.port) : undefined,
        transport: form.transport,
      }),
    onSuccess: setSipCheck,
  });

  const ask = (k) => needs.length === 0 || needs.includes(k);
  const needsKey = !st.platform.ai && !st.elevenlabs.ownConnected;
  const short =
    approve.error?.code === 'WALLET_LOW' ? (approve.error.details?.short ?? null) : null;
  const topUps = useQuery({
    queryKey: ['voice-wallet', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/wallet`),
    enabled: short != null,
  });

  let footer;
  if (stage === 'mode')
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => setStage('details')} disabled={st.missing.includes('knowledge')}>
          Continue
        </Button>
      </>
    );
  else if (stage === 'details')
    footer = (
      <>
        <Button variant="ghost" onClick={() => setStage('mode')}>
          Back
        </Button>
        <Button onClick={() => plan.mutate()} loading={plan.isPending}>
          See prices
        </Button>
      </>
    );
  else if (activation?.status === 'awaiting_approval')
    footer = (
      <>
        <Button variant="ghost" onClick={() => setStage('details')}>
          Change
        </Button>
        <Button onClick={() => approve.mutate()} loading={approve.isPending}>
          Approve and set up
        </Button>
      </>
    );
  else
    footer = (
      <Button onClick={onClose} variant={activation?.status === 'running' ? 'ghost' : 'default'}>
        {activation?.status === 'running' ? 'Close (keeps going)' : 'Done'}
      </Button>
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Activate phone calling with AI"
      description="Your AI answers your business line, books, takes messages and passes calls to you."
      footer={footer}
    >
      {stage === 'mode' && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              {
                key: 'platform',
                icon: Sparkles,
                title: 'Use our phone line',
                text:
                  st.platform.free > 0
                    ? 'We give you a number and set everything up. Prepaid: pay per month and per minute from your call wallet.'
                    : 'No numbers are free right now.',
                disabled: !st.platform.free,
              },
              {
                key: 'own',
                icon: Server,
                title: 'Connect my own provider',
                text: '6X Communications, FlyNumber, CloudyVoice or any SIP provider. You pay them directly.',
              },
            ].map((o) => (
              <button
                key={o.key}
                type="button"
                disabled={o.disabled}
                onClick={() => setMode(o.key)}
                className={`rounded-xl border p-4 text-left transition disabled:opacity-50 ${
                  mode === o.key ? 'border-primary ring-2 ring-primary/30' : 'border-border'
                }`}
              >
                <o.icon className="mb-2 size-5 text-primary" />
                <p className="font-medium">{o.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">{o.text}</p>
              </button>
            ))}
          </div>
          <div>
            <p className="mb-2 text-sm font-medium">What we checked</p>
            <Checklist checks={st.checks} workspace={workspace} />
          </div>
          {st.demo && (
            <Alert title="Demo Mode">
              This runs the whole setup with a demo number: nothing is charged and no real calls are
              made.
            </Alert>
          )}
        </div>
      )}

      {stage === 'details' && (
        <div className="space-y-4">
          {mode === 'own' && (
            <>
              <Field label="Your phone provider">
                {(a) => (
                  <Select
                    {...a}
                    value={providerKey}
                    onChange={(e) => setProviderKey(e.target.value)}
                  >
                    {st.own.providers.map((p) => (
                      <option key={p.key} value={p.key}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {prov && (
                <div className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                  <p>
                    <span className="font-medium text-foreground">Numbers:</span>{' '}
                    {prov.facts.numbers}
                  </p>
                  <p>
                    <span className="font-medium text-foreground">Calls:</span>{' '}
                    {prov.facts.outbound}
                  </p>
                  {prov.facts.kyc && (
                    <p>
                      <span className="font-medium text-foreground">Verification:</span>{' '}
                      {prov.facts.kyc}
                    </p>
                  )}
                </div>
              )}
              {providerKey === 'custom' && ask('providerName') && (
                <Field label="Provider name" optional>
                  {(a) => <Input {...a} value={form.providerName} onChange={set('providerName')} />}
                </Field>
              )}
              {ask('e164') && (
                <Field
                  label="Your phone number with this provider"
                  error={needs.includes('e164') ? 'Needed' : undefined}
                >
                  {(a) => (
                    <Input
                      {...a}
                      value={form.e164}
                      onChange={set('e164')}
                      placeholder="0201 234 5678"
                    />
                  )}
                </Field>
              )}
              {ask('sip') && (
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_7rem]">
                  <Field
                    label="SIP host"
                    hint={
                      prov?.defaults?.host ? `Leave empty for ${prov.defaults.host}` : undefined
                    }
                    error={needs.includes('sip') ? 'Needed' : undefined}
                  >
                    {(a) => (
                      <Input
                        {...a}
                        value={form.host}
                        onChange={set('host')}
                        placeholder={prov?.defaults?.host || 'sip.provider.com'}
                      />
                    )}
                  </Field>
                  <Field label="Port" optional>
                    {(a) => (
                      <Input {...a} value={form.port} onChange={set('port')} placeholder="5060" />
                    )}
                  </Field>
                  <Field label="Transport">
                    {(a) => (
                      <Select {...a} value={form.transport} onChange={set('transport')}>
                        <option value="udp">UDP</option>
                        <option value="tcp">TCP</option>
                        <option value="tls">TLS</option>
                      </Select>
                    )}
                  </Field>
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="SIP username" optional>
                  {(a) => (
                    <Input
                      {...a}
                      value={form.username}
                      onChange={set('username')}
                      autoComplete="off"
                    />
                  )}
                </Field>
                <Field label="SIP password" optional hint="Kept encrypted.">
                  {(a) => (
                    <Input
                      {...a}
                      type="password"
                      value={form.password}
                      onChange={set('password')}
                      autoComplete="new-password"
                    />
                  )}
                </Field>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => testSip.mutate()}
                  loading={testSip.isPending}
                >
                  Test connection
                </Button>
                {sipCheck && (
                  <span className={sipCheck.ok ? 'text-success' : 'text-danger'}>
                    {sipCheck.detail}
                  </span>
                )}
              </div>
            </>
          )}
          {(needsKey || needs.includes('elevenlabsKey') || mode === 'own') &&
            st.elevenlabs.allowOwn &&
            !st.elevenlabs.ownConnected && (
              <Field
                label="Your ElevenLabs API key"
                optional={!needsKey}
                hint={
                  needsKey
                    ? 'Needed: the platform has no ElevenLabs account yet.'
                    : 'Optional: use your own ElevenLabs account and pay them for AI minutes.'
                }
              >
                {(a) => (
                  <Input
                    {...a}
                    type="password"
                    value={form.elevenlabsKey}
                    onChange={set('elevenlabsKey')}
                    autoComplete="off"
                  />
                )}
              </Field>
            )}
          <Field
            label="Your mobile, for a test call at the end"
            optional
            hint="We ring it once everything is set up."
          >
            {(a) => (
              <Input
                {...a}
                value={form.testNumber}
                onChange={set('testNumber')}
                placeholder="0803 123 4567"
              />
            )}
          </Field>
        </div>
      )}

      {stage === 'progress' && activation && (
        <div className="space-y-4">
          {activation.status === 'awaiting_approval' ? (
            <>
              <p className="text-sm">
                Nothing has been set up or charged yet. Check the details and approve.
              </p>
              <Quote activation={activation} />
              {short != null && (
                <Alert variant="warning" title="Top up your call wallet first">
                  <p>
                    You need {money(short, activation.quote.currency)} more. Calls stop when the
                    wallet is empty, never on credit.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(topUps.data?.topUps.amounts ?? [])
                      .filter((a) => a >= short)
                      .slice(0, 3)
                      .map((a) => (
                        <Button
                          key={a}
                          size="sm"
                          onClick={() => topUp.mutate(a)}
                          loading={topUp.isPending && topUp.variables === a}
                        >
                          Add {money(a, activation.quote.currency)}
                        </Button>
                      ))}
                  </div>
                </Alert>
              )}
            </>
          ) : (
            <Progress activation={activation} />
          )}
        </div>
      )}
    </Dialog>
  );
}

/** Lines, wallet and "Call with AI" (shown above the numbers on the Receptionist page). */
export function AiPhoneCard({ workspace, canManage }) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get('phone') === '1');
  const [to, setTo] = useState('');
  const q = useQuery({
    queryKey: ['ai-phone', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/ai-phone`),
  });
  const call = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/receptionist/ai-phone/call`, { to }),
    onSuccess: () => {
      toast.success('Calling now: the call shows in your call log when it ends.');
      setTo('');
    },
    onError: (e) => toast.error(e.message),
  });
  const disconnect = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/receptionist/ai-phone/elevenlabs`),
    onSuccess: (r) => qc.setQueryData(['ai-phone', workspace.id], r),
    onError: (e) => toast.error(e.message),
  });
  const close = () => {
    setOpen(false);
    if (params.get('phone')) {
      params.delete('phone');
      setParams(params, { replace: true });
    }
    qc.invalidateQueries({ queryKey: ['ai-phone', workspace.id] });
    qc.invalidateQueries({ queryKey: ['receptionist', workspace.id] });
  };
  const st = q.data;
  if (!st?.available) return null;
  const w = st.wallet;
  return (
    <Card className="mb-4">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2">
            <Bot className="size-5" /> Phone calling with AI
          </CardTitle>
          <CardDescription>
            A natural-sounding AI voice answers your line, books appointments, takes messages and
            can call customers back.
          </CardDescription>
        </div>
        {canManage && (
          <Button onClick={() => setOpen(true)} className="shrink-0" data-tour="ai-phone">
            <PhoneCall className="size-4" />
            {st.lines.length ? 'Add another line' : 'Activate phone calling with AI'}
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {st.activation?.status === 'running' && (
          <Alert title="Setting up…">
            Your line is being set up.{' '}
            <button type="button" className="underline" onClick={() => setOpen(true)}>
              See progress
            </button>
          </Alert>
        )}
        {st.elevenlabs.lastError && (
          <Alert variant="warning" title="The AI agent needs attention">
            {st.elevenlabs.lastError}
          </Alert>
        )}
        {st.lines.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {st.lines.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium tabular-nums">
                    {phone(l.e164)}
                    {l.paused ? (
                      <Badge variant="danger">Paused: wallet empty</Badge>
                    ) : (
                      <Badge variant="success">AI answering</Badge>
                    )}
                    {l.ownProvider && <Badge variant="outline">Your {l.provider}</Badge>}
                  </p>
                  {l.prices && (
                    <p className="text-xs text-muted-foreground">
                      {money(l.prices.inbound, l.prices.currency)}/min answered ·{' '}
                      {money(l.prices.outbound, l.prices.currency)}/min outgoing
                      {l.prices.numberMonthly
                        ? ` · ${money(l.prices.numberMonthly, l.prices.currency)}/month`
                        : ''}
                    </p>
                  )}
                  {l.ownProvider && l.forwardTo && (
                    <p className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                      <span className="min-w-0 break-all">
                        In your {l.provider} panel, send calls to <code>{l.forwardTo}</code>
                      </span>
                      <CopyButton text={l.forwardTo} label="Copy" className="shrink-0" />
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="min-w-0 rounded-lg border border-border p-3">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Wallet className="size-4" /> Call wallet
            </p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {money(w.balance, w.currency)}
            </p>
            <p className="text-xs text-muted-foreground">
              Pays for our phone numbers and call minutes. Calls pause when it’s empty, never on
              credit.
            </p>
            {canManage && <TopUp workspace={workspace} />}
          </div>
          {st.lines.length > 0 && (
            <div className="min-w-0 rounded-lg border border-border p-3">
              <p className="flex items-center gap-2 text-sm font-medium">
                <PhoneOutgoing className="size-4" /> Call with AI
              </p>
              <p className="text-xs text-muted-foreground">
                Your AI rings a customer (follow-ups, reminders). Do-not-call lists and quiet hours
                are respected.
              </p>
              <form
                className="mt-2 flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  call.mutate();
                }}
              >
                <Input
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                  placeholder="0803 123 4567"
                  aria-label="Number to call"
                />
                <Button type="submit" loading={call.isPending} disabled={to.trim().length < 5}>
                  Call
                </Button>
              </form>
            </div>
          )}
        </div>
        {st.elevenlabs.ownConnected && canManage && (
          <p className="text-xs text-muted-foreground">
            Using your own ElevenLabs account.{' '}
            <button
              type="button"
              className="underline"
              onClick={() => disconnect.mutate()}
              disabled={disconnect.isPending}
            >
              Stop using it
            </button>
          </p>
        )}
      </CardContent>
      {open && st && <ActivateDialog open onClose={close} workspace={workspace} status={st} />}
    </Card>
  );
}

function TopUp({ workspace }) {
  const q = useQuery({
    queryKey: ['voice-wallet', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/wallet`),
  });
  const top = useMutation({
    mutationFn: (amount) => api.post(`/w/${workspace.id}/receptionist/wallet/top-up`, { amount }),
    onSuccess: (r) => {
      if (r.url) window.location.assign(r.url);
      else toast.success('Wallet topped up');
    },
    onError: (e) => toast.error(e.message),
  });
  const t = q.data?.topUps;
  if (!t?.amounts?.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {t.amounts.map((a) => (
        <Button
          key={a}
          size="sm"
          variant="outline"
          onClick={() => top.mutate(a)}
          loading={top.isPending && top.variables === a}
        >
          + {money(a, t.currency)}
        </Button>
      ))}
    </div>
  );
}
