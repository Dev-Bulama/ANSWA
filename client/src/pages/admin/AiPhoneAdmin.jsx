/**
 * Admin → Voice → AI phone calling (D-217): ElevenLabs connection, prices and wallet settings,
 * SIP providers (credentials, rates, priority, health), the number pool, usage and the log.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';
import { SecretField } from './Settings';

const KEY = ['admin-ai-phone'];
const when = (d) => (d ? new Date(d).toLocaleString() : '—');

function ElevenLabsCard({ g, data, el }) {
  const test = useMutation({
    mutationFn: () => api.post('/admin/voice/ai-phone/elevenlabs/test'),
    onSuccess: (r) => (r.ok ? toast.success(r.detail) : toast.error(r.detail)),
  });
  const ap = g.values.aiPhone ?? {};
  const num = (path) => ({
    value: path.split('.').reduce((o, k) => o?.[k], g.values) ?? '',
    onChange: (e) => g.setPath(path, e.target.value === '' ? 0 : Number(e.target.value)),
  });
  return (
    <Card className="min-w-0 lg:col-span-2">
      <CardHeader>
        <CardTitle>AI phone calling (ElevenLabs)</CardTitle>
        <CardDescription>
          The voice AI that answers and makes calls over SIP. Businesses press “Activate phone
          calling with AI” on their Receptionist page.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-6">
            <Switch
              checked={Boolean(g.values.elevenlabs?.enabled)}
              onChange={(v) => g.setPath('elevenlabs.enabled', v)}
              label="ElevenLabs calling on"
            />
            <Switch
              checked={Boolean(ap.enabled)}
              onChange={(v) => g.setPath('aiPhone.enabled', v)}
              label="Show the button to businesses"
            />
            <Switch
              checked={g.values.elevenlabs?.allowOwnKey !== false}
              onChange={(v) => g.setPath('elevenlabs.allowOwnKey', v)}
              label="Businesses may use their own key"
            />
          </div>
          <SecretField
            secretKey="voice.elevenlabs.apiKey"
            label="ElevenLabs API key"
            status={data.secrets['voice.elevenlabs.apiKey']}
            hint="elevenlabs.io → Developers → API keys (Conversational AI access)."
          />
          <SecretField
            secretKey="voice.elevenlabs.webhookSecret"
            label="Post-call webhook secret"
            status={data.secrets['voice.elevenlabs.webhookSecret']}
            hint="ElevenLabs → Agents → Settings → Post-call webhook: paste the URL below, then copy its secret here."
          />
          <div>
            <p className="text-sm font-medium">Post-call webhook URL</p>
            <Snippet code={el.webhookUrl} />
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => test.mutate()}
            loading={test.isPending}
          >
            Test the key
          </Button>
        </div>
        <div className="grid min-w-0 content-start gap-3 sm:grid-cols-2">
          <Field label="AI model (LLM)" hint="ElevenLabs agent LLM id.">
            {(a) => <Input {...a} {...g.bind('elevenlabs.llm')} autoComplete="off" />}
          </Field>
          <Field label="Voice model" hint="e.g. eleven_flash_v2_5 (fastest).">
            {(a) => <Input {...a} {...g.bind('elevenlabs.ttsModel')} autoComplete="off" />}
          </Field>
          <Field label="Voice ID" optional hint="Empty = ElevenLabs’ default voice.">
            {(a) => <Input {...a} {...g.bind('elevenlabs.voiceId')} autoComplete="off" />}
          </Field>
          <Field label="AI cost per minute (USD)" hint="What ElevenLabs charges you.">
            {(a) => <Input {...a} type="number" step="0.01" {...num('elevenlabs.usdPerMinute')} />}
          </Field>
          <Field label="Margin (%)" hint="Added to provider + AI cost.">
            {(a) => <Input {...a} type="number" {...num('aiPhone.marginPercent')} />}
          </Field>
          <Field label="₦ per US$" hint="Converts USD costs to naira prices.">
            {(a) => <Input {...a} type="number" {...num('aiPhone.usdRate.NGN')} />}
          </Field>
          <Field label="Minimum wallet to start (kobo)" hint="On top of the first month.">
            {(a) => <Input {...a} type="number" {...num('aiPhone.minStart.NGN')} />}
          </Field>
          <Field label="Low-balance warning (kobo)">
            {(a) => <Input {...a} type="number" {...num('aiPhone.lowBalance.NGN')} />}
          </Field>
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={(e) => g.save(e, (x) => ({ elevenlabs: x.elevenlabs, aiPhone: x.aiPhone }))}
          loading={g.saving}
        >
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

function ProviderEditor({ p, onClose }) {
  const qc = useQueryClient();
  const [v, setV] = useState({
    name: p.name,
    website: p.website ?? '',
    enabled: p.enabled,
    priority: p.priority,
    host: p.sip.host,
    port: p.sip.port,
    transport: p.sip.transport,
    username: p.sip.username,
    password: '',
    numberMonthlyUsd: p.rates.numberMonthlyUsd ?? '',
    inboundUsd: p.rates.inboundUsd ?? '',
    outboundUsd: p.rates.outboundUsd ?? '',
    notes: p.notes ?? '',
  });
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e.target.value }));
  const nOrNull = (x) => (x === '' || x == null ? null : Number(x));
  const save = useMutation({
    mutationFn: () =>
      api.patch(`/admin/voice/ai-phone/providers/${p.id}`, {
        name: v.name,
        website: v.website,
        enabled: v.enabled,
        priority: Number(v.priority) || 0,
        sip: {
          host: v.host,
          port: Number(v.port) || 5060,
          transport: v.transport,
          username: v.username,
        },
        ...(v.password ? { password: v.password } : {}),
        rates: {
          numberMonthlyUsd: nOrNull(v.numberMonthlyUsd),
          inboundUsd: nOrNull(v.inboundUsd),
          outboundUsd: nOrNull(v.outboundUsd),
        },
        notes: v.notes,
      }),
    onSuccess: () => {
      toast.success('Provider saved');
      qc.invalidateQueries({ queryKey: KEY });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={`Edit ${p.name}`}
      description="Businesses are offered this provider’s pool numbers once it’s on, has a SIP host and has prices."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Switch
          checked={v.enabled}
          onChange={(x) => setV((s) => ({ ...s, enabled: x }))}
          label="Offer to businesses"
        />
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
          <Field label="Name">
            {(a) => <Input {...a} value={v.name} onChange={set('name')} />}
          </Field>
          <Field label="Priority" hint="Lower first.">
            {(a) => <Input {...a} type="number" value={v.priority} onChange={set('priority')} />}
          </Field>
        </div>
        <Field label="Website" optional>
          {(a) => <Input {...a} value={v.website} onChange={set('website')} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_6rem]">
          <Field label="SIP host">
            {(a) => <Input {...a} value={v.host} onChange={set('host')} autoComplete="off" />}
          </Field>
          <Field label="Port">
            {(a) => <Input {...a} value={v.port} onChange={set('port')} />}
          </Field>
          <Field label="Transport">
            {(a) => (
              <Select {...a} value={v.transport} onChange={set('transport')}>
                <option value="udp">UDP</option>
                <option value="tcp">TCP</option>
                <option value="tls">TLS</option>
              </Select>
            )}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="SIP username" optional>
            {(a) => (
              <Input {...a} value={v.username} onChange={set('username')} autoComplete="off" />
            )}
          </Field>
          <Field
            label="SIP password"
            optional
            hint={p.hasPassword ? 'Saved. Type to replace.' : 'Kept encrypted.'}
          >
            {(a) => (
              <Input
                {...a}
                type="password"
                value={v.password}
                onChange={set('password')}
                autoComplete="new-password"
              />
            )}
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Number, US$/month">
            {(a) => (
              <Input
                {...a}
                type="number"
                step="0.01"
                value={v.numberMonthlyUsd}
                onChange={set('numberMonthlyUsd')}
              />
            )}
          </Field>
          <Field label="Inbound, US$/min">
            {(a) => (
              <Input
                {...a}
                type="number"
                step="0.001"
                value={v.inboundUsd}
                onChange={set('inboundUsd')}
              />
            )}
          </Field>
          <Field label="Outbound, US$/min">
            {(a) => (
              <Input
                {...a}
                type="number"
                step="0.001"
                value={v.outboundUsd}
                onChange={set('outboundUsd')}
              />
            )}
          </Field>
        </div>
        <Field label="Notes" optional hint="Account manager, written rates, verification status.">
          {(a) => <Textarea {...a} rows={3} value={v.notes} onChange={set('notes')} />}
        </Field>
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">What we know about {p.name}</summary>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
            {Object.entries(p.facts ?? {}).map(([k, val]) => (
              <div key={k} className="contents">
                <dt className="font-medium capitalize text-foreground">{k}</dt>
                <dd>{val}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    </Dialog>
  );
}

function AddNumbers({ p, onClose }) {
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [country, setCountry] = useState('NG');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const add = useMutation({
    mutationFn: () =>
      api.post(`/admin/voice/ai-phone/providers/${p.id}/numbers`, {
        numbers: text
          .split(/[\n,;]+/)
          .map((x) => x.trim())
          .filter(Boolean),
        country,
        sipUsername: user || undefined,
        sipPassword: pass || undefined,
      }),
    onSuccess: (r) => {
      toast.success(
        `${r.added.length} added${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`,
      );
      qc.invalidateQueries({ queryKey: KEY });
      if (!r.skipped.length) onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Add ${p.name} numbers to the pool`}
      description="Numbers you bought in the provider’s panel. Point each one at the ElevenLabs SIP address shown in the pool list."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} loading={add.isPending} disabled={!text.trim()}>
            Add numbers
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Numbers" hint="One per line.">
          {(a) => (
            <Textarea
              {...a}
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={'0201 234 5678\n+234 201 234 5679'}
            />
          )}
        </Field>
        <Field label="Country">
          {(a) => (
            <Input
              {...a}
              value={country}
              onChange={(e) => setCountry(e.target.value.toUpperCase().slice(0, 2))}
            />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="SIP username for these numbers" optional hint="Empty = the provider’s.">
            {(a) => <Input {...a} value={user} onChange={(e) => setUser(e.target.value)} />}
          </Field>
          <Field label="SIP password" optional>
            {(a) => (
              <Input
                {...a}
                type="password"
                value={pass}
                onChange={(e) => setPass(e.target.value)}
                autoComplete="new-password"
              />
            )}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}

function Providers({ data }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(null);
  const [name, setName] = useState('');
  const test = useMutation({
    mutationFn: (p) => api.post(`/admin/voice/ai-phone/providers/${p.id}/test`),
    onSuccess: (r) => {
      (r.ok ? toast.success : toast.error)(r.detail);
      qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast.error(e.message),
  });
  const create = useMutation({
    mutationFn: () => api.post('/admin/voice/ai-phone/providers', { name }),
    onSuccess: (r) => {
      setName('');
      qc.invalidateQueries({ queryKey: KEY });
      setEditing(r.provider);
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (p) => api.del(`/admin/voice/ai-phone/providers/${p.id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card className="min-w-0 lg:col-span-2">
      <CardHeader>
        <CardTitle>SIP providers</CardTitle>
        <CardDescription>
          None of these providers has a public API for buying numbers, so numbers are bought in
          their panels and added to the pool here. Calls and prices are automatic after that.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="divide-y divide-border rounded-lg border border-border">
          {data.providers.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {p.name}
                  {p.sellable ? (
                    <Badge variant="success">Offered</Badge>
                  ) : p.enabled ? (
                    <Badge variant="warning">Needs SIP host + prices</Badge>
                  ) : (
                    <Badge variant="secondary">Off</Badge>
                  )}
                  <Badge variant="outline">Manual numbers</Badge>
                  {p.status === 'down' && <Badge variant="danger">Unreachable</Badge>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {p.sip.host || 'No SIP host'} · {p.numbers.available} free · {p.numbers.assigned}{' '}
                  in use
                  {p.rates.numberMonthlyUsd != null &&
                    ` · $${p.rates.numberMonthlyUsd}/mo, $${p.rates.outboundUsd ?? 0}/min out`}
                  {p.checkedAt && ` · checked ${when(p.checkedAt)}`}
                </p>
                {p.lastError && <p className="text-xs text-danger">{p.lastError}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setEditing(p)}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => test.mutate(p)}
                  loading={test.isPending && test.variables?.id === p.id}
                  disabled={!p.sip.host}
                >
                  Test
                </Button>
                <Button size="sm" onClick={() => setAdding(p)}>
                  <Plus className="size-4" /> Numbers
                </Button>
                {p.key.startsWith('custom-') && (
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove ${p.name}`}
                    onClick={() => remove.mutate(p)}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Input
            className="max-w-xs"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Another SIP provider"
            aria-label="New provider name"
          />
          <Button type="submit" variant="outline" disabled={name.trim().length < 2}>
            Add provider
          </Button>
        </form>
      </CardContent>
      {editing && <ProviderEditor p={editing} onClose={() => setEditing(null)} />}
      {adding && <AddNumbers p={adding} onClose={() => setAdding(null)} />}
    </Card>
  );
}

function Pool({ data }) {
  const qc = useQueryClient();
  const retire = useMutation({
    mutationFn: (n) => api.del(`/admin/voice/ai-phone/numbers/${n.id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card className="min-w-0 lg:col-span-2">
      <CardHeader>
        <CardTitle>Number pool</CardTitle>
        <CardDescription>
          In each provider’s panel, send calls for a number to its “Forward to” address so the AI
          answers. A released number comes back here.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!data.pool.length ? (
          <p className="text-sm text-muted-foreground">No numbers yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3">Number</th>
                  <th className="py-2 pr-3">Provider</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Forward to</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.pool.map((n) => (
                  <tr key={n.id}>
                    <td className="py-2 pr-3 tabular-nums">{n.e164}</td>
                    <td className="py-2 pr-3">{n.provider}</td>
                    <td className="py-2 pr-3">
                      {n.status === 'assigned' ? (
                        <Badge>{n.business ?? 'In use'}</Badge>
                      ) : (
                        <Badge variant="success">Free</Badge>
                      )}
                    </td>
                    <td className="break-all py-2 pr-3 font-mono text-xs">{n.forwardTo}</td>
                    <td className="py-2 text-right">
                      {n.status === 'available' && (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Retire ${n.e164}`}
                          onClick={() => retire.mutate(n)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Usage({ data }) {
  const qc = useQueryClient();
  const [credit, setCredit] = useState(null);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const grant = useMutation({
    mutationFn: () =>
      api.post(`/admin/voice/ai-phone/wallets/${credit.id}`, {
        amount: Math.round(Number(amount) * 100),
        note,
      }),
    onSuccess: () => {
      toast.success('Wallet updated');
      setCredit(null);
      setAmount('');
      setNote('');
      qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Usage (30 days)</CardTitle>
        <CardDescription>AI calls, minutes, our cost and what businesses paid.</CardDescription>
      </CardHeader>
      <CardContent>
        {!data.usage.length ? (
          <p className="text-sm text-muted-foreground">No AI calls yet.</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {data.usage.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{u.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {u.calls} calls · {u.minutes} min · cost ${u.costUsd.toFixed(2)} · paid{' '}
                    {formatMoney(u.charged, u.currency ?? 'NGN')} · wallet{' '}
                    {formatMoney(u.wallet, u.currency ?? 'NGN')}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => setCredit(u)}>
                  Adjust wallet
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {credit && (
        <Dialog
          open
          onClose={() => setCredit(null)}
          title={`Adjust ${credit.name}’s call wallet`}
          description="Positive adds money (refund, goodwill); negative takes it away."
          footer={
            <Button
              onClick={() => grant.mutate()}
              loading={grant.isPending}
              disabled={!Number(amount) || note.trim().length < 2}
            >
              Save
            </Button>
          }
        >
          <div className="space-y-3">
            <Field label={`Amount (${credit.currency ?? 'NGN'})`}>
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
              )}
            </Field>
            <Field label="Reason">
              {(a) => <Input {...a} value={note} onChange={(e) => setNote(e.target.value)} />}
            </Field>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

function Logs({ data }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Integration log</CardTitle>
        <CardDescription>Setups, provider checks and ElevenLabs errors.</CardDescription>
      </CardHeader>
      <CardContent>
        {!data.logs.length ? (
          <p className="text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="max-h-80 space-y-2 overflow-y-auto text-xs">
            {data.logs.map((l, i) => (
              <li key={i} className="min-w-0">
                <span className={l.ok ? 'text-success' : 'text-danger'}>{l.ok ? '✓' : '✗'}</span>{' '}
                <span className="font-medium">{l.action}</span>
                {l.provider && ` · ${l.provider}`}
                {l.business && ` · ${l.business}`}
                <span className="text-muted-foreground"> · {when(l.at)}</span>
                {l.detail && <p className="break-words text-muted-foreground">{l.detail}</p>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** Everything for AI phone calling, shown on Admin → Voice. */
export function AiPhoneAdmin({ g, data }) {
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get('/admin/voice/ai-phone') });
  if (!q.data) return <Skeleton className="h-64 rounded-xl lg:col-span-2" />;
  const d = q.data;
  return (
    <>
      {!d.elevenlabs.keySet && (
        <Alert className="lg:col-span-2" variant="warning" title="ElevenLabs isn’t connected">
          Without a key, only businesses with their own ElevenLabs account (or Demo Mode) can turn
          on phone calling with AI.
        </Alert>
      )}
      <ElevenLabsCard g={g} data={data} el={d.elevenlabs} />
      <Providers data={d} />
      <Pool data={d} />
      <Usage data={d} />
      <Logs data={d} />
    </>
  );
}
