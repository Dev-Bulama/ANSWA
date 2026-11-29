import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle, DollarSign, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatNumber, formatDate } from '@/lib/utils';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { SecretField, TestResult, useGroup } from './Settings';

const usd = (micros) => `$${(Number(micros ?? 0) / 1e6).toFixed(2)}`;
const PROVIDER_LABEL = { anthropic: 'Anthropic', openai: 'OpenAI', voyage: 'Voyage AI' };

function AccessTab({ ai, secrets, plans }) {
  const g = useGroup('ai', ai);
  const [tests, setTests] = useState({});
  const qc = useQueryClient();
  const test = async (p) => {
    setTests((t) => ({ ...t, [p]: { loading: true } }));
    const r = await api.post(`/admin/ai/test/${p}`);
    setTests((t) => ({ ...t, [p]: r }));
  };
  const resume = async () => {
    const r = await api.post('/admin/ai/resume');
    toast[r.stillOverCap ? 'warning' : 'success'](
      r.stillOverCap ? 'Still over today’s cap: raise the cap first.' : 'Platform keys resumed',
    );
    qc.invalidateQueries({ queryKey: ['admin-settings'] });
  };
  const paused = ai.globalKey?.disabledUntil && new Date(ai.globalKey.disabledUntil) > new Date();
  const setPlan = (code, k, v) => g.setPath(`plans.${code}.${k}`, v);
  return (
    <div className="space-y-6">
      {paused && (
        <Alert
          variant="danger"
          title={`Platform keys are paused until ${formatDate(ai.globalKey.disabledUntil, { time: true })}`}
          action={
            <Button size="sm" onClick={resume}>
              Resume now
            </Button>
          }
        >
          Today’s platform-key spend reached the daily cap. Workspaces with their own keys are
          unaffected.
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Platform API keys</CardTitle>
          <CardDescription>
            Used by workspaces without their own key (when their plan allows it). Encrypted at rest;
            never shown in full.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {['anthropic', 'openai', 'voyage'].map((p) => (
            <div key={p} className="space-y-2">
              <SecretField
                secretKey={`ai.${p}.apiKey`}
                label={`${PROVIDER_LABEL[p]} API key`}
                status={secrets[`ai.${p}.apiKey`]}
                hint={
                  p === 'voyage'
                    ? 'Optional: embeddings for Claude-only workspaces.'
                    : p === 'openai'
                      ? 'Also used for embeddings, moderation and (later) images and voice.'
                      : undefined
                }
              />
              {secrets[`ai.${p}.apiKey`]?.set && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => test(p)}
                    loading={tests[p]?.loading}
                  >
                    Test connection
                  </Button>
                  {tests[p] && !tests[p].loading && (
                    <TestResult
                      result={
                        tests[p].ok ? { ok: true, driver: p, detail: tests[p].detail } : tests[p]
                      }
                    />
                  )}
                </div>
              )}
            </div>
          ))}
          <Alert>
            No platform keys yet? The app runs in Demo Mode: replies come from a built-in demo model
            that answers from the knowledge base.
          </Alert>
        </CardContent>
      </Card>

      <Card>
        <form
          onSubmit={(e) =>
            g.save(e, (v) => ({
              globalKey: {
                enabled: v.globalKey.enabled,
                dailyCapUsd: Number(v.globalKey.dailyCapUsd),
              },
              plans: v.plans,
            }))
          }
        >
          <CardHeader>
            <CardTitle>Who may use the platform key</CardTitle>
            <CardDescription>
              Workspace order: their own key → platform key (if allowed and under quota) → “Add your
              key / Upgrade” prompt. Per-workspace overrides are on each workspace’s page.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium">Allow workspaces to use the platform key</p>
                <p className="text-sm text-muted-foreground">Master switch for all plans.</p>
              </div>
              <Switch
                checked={Boolean(g.values.globalKey?.enabled)}
                onChange={(v) => g.setPath('globalKey.enabled', v)}
                label="Allow platform key"
              />
            </div>
            <Field
              label="Daily platform spend cap (USD)"
              hint="Platform keys pause automatically until midnight UTC when today’s spend reaches this, and staff are alerted. 0 = no cap."
              error={g.errors['globalKey.dailyCapUsd']}
            >
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  min={0}
                  step="1"
                  {...g.bind('globalKey.dailyCapUsd', { type: 'number' })}
                  className="max-w-48"
                />
              )}
            </Field>
            <Table>
              <THead>
                <tr>
                  <TH>Plan</TH>
                  <TH>Platform key</TH>
                  <TH>Monthly messages</TH>
                  <TH>Spend cap / workspace (USD, 0 = none)</TH>
                </tr>
              </THead>
              <TBody>
                {plans.map((p) => (
                  <TR key={p.code}>
                    <TD className="font-medium">{p.name}</TD>
                    <TD>
                      <Switch
                        checked={Boolean(g.values.plans?.[p.code]?.allowGlobal)}
                        onChange={(v) => setPlan(p.code, 'allowGlobal', v)}
                        label={`Platform key for ${p.name}`}
                      />
                    </TD>
                    <TD className="text-muted-foreground">
                      {formatNumber(p.limits.ai_messages)}{' '}
                      <span className="text-xs">(plan limit)</span>
                    </TD>
                    <TD>
                      <Input
                        type="number"
                        min={0}
                        className="h-8 w-28"
                        value={g.values.plans?.[p.code]?.spendCapUsd ?? 0}
                        onChange={(e) => setPlan(p.code, 'spendCapUsd', Number(e.target.value))}
                        aria-label={`Spend cap for ${p.name}`}
                      />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={g.saving}>
              Save access rules
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}

function ModelsTab({ ai, plans }) {
  const g = useGroup('ai', ai);
  const models = g.values.models ?? [];
  const setModel = (i, k, v) =>
    g.setValues((s) => ({
      ...s,
      models: s.models.map((m, j) => (j === i ? { ...m, [k]: v } : m)),
    }));
  const ids = models.map((m) => m.id);
  return (
    <form
      onSubmit={(e) =>
        g.save(e, (v) => ({
          models: v.models.map(({ verify, ...m }) => ({
            ...m,
            input: Number(m.input),
            output: Number(m.output),
            ...(verify ? { verify } : {}),
          })),
          defaults: v.defaults,
          plans: v.plans,
        }))
      }
      className="space-y-6"
    >
      <Card>
        <CardHeader>
          <CardTitle>Models & prices</CardTitle>
          <CardDescription>
            Model IDs and USD prices per 1M tokens, used for cost estimates and spend caps. Check
            them against each provider’s pricing page; rows marked “verify” were not confirmed when
            seeded.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {models.map((m, i) => (
            <div
              key={i}
              className="grid grid-cols-2 gap-2 rounded-lg border border-border p-3 sm:grid-cols-[1.3fr_1fr_1.2fr_.7fr_.7fr_auto] sm:items-center"
            >
              <Input
                value={m.id}
                onChange={(e) => setModel(i, 'id', e.target.value)}
                aria-label="Model ID"
                className="font-mono text-xs"
              />
              <Select
                value={m.provider}
                onChange={(e) => setModel(i, 'provider', e.target.value)}
                aria-label="Provider"
              >
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI</option>
              </Select>
              <Input
                value={m.label}
                onChange={(e) => setModel(i, 'label', e.target.value)}
                aria-label="Label"
              />
              <Input
                type="number"
                step="0.01"
                min={0}
                value={m.input}
                onChange={(e) => setModel(i, 'input', e.target.value)}
                aria-label="Input price per 1M"
              />
              <Input
                type="number"
                step="0.01"
                min={0}
                value={m.output}
                onChange={(e) => setModel(i, 'output', e.target.value)}
                aria-label="Output price per 1M"
              />
              <div className="flex items-center gap-1">
                {m.verify && (
                  <Badge
                    variant="warning"
                    title="Price not confirmed: check the provider’s pricing page"
                  >
                    <AlertTriangle className="size-3" /> verify
                  </Badge>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() =>
                    g.setValues((s) => ({ ...s, models: s.models.filter((_, j) => j !== i) }))
                  }
                  aria-label={`Remove ${m.id}`}
                >
                  <Trash2 />
                </Button>
              </div>
            </div>
          ))}
          <p className="hidden text-xs text-muted-foreground sm:block">
            Columns: model ID · provider · display name · input $/1M · output $/1M
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              g.setValues((s) => ({
                ...s,
                models: [
                  ...s.models,
                  { id: '', provider: 'anthropic', label: '', input: 0, output: 0 },
                ],
              }))
            }
          >
            <Plus /> Add model
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Defaults & plan access</CardTitle>
          <CardDescription>
            New assistants start with the default model. Leave a plan’s list empty to allow every
            model.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Default model">
              {(a) => (
                <Select
                  {...a}
                  value={g.values.defaults?.model ?? ''}
                  onChange={(e) => {
                    const m = models.find((x) => x.id === e.target.value);
                    g.setPath('defaults.model', m.id);
                    g.setPath('defaults.provider', m.provider);
                  }}
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Default backup model">
              {(a) => (
                <Select
                  {...a}
                  value={g.values.defaults?.fallbackModel ?? ''}
                  onChange={(e) => {
                    const m = models.find((x) => x.id === e.target.value);
                    g.setPath('defaults.fallbackModel', m?.id ?? null);
                    g.setPath('defaults.fallbackProvider', m?.provider ?? null);
                  }}
                >
                  <option value="">None</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {plans.map((p) => (
            <fieldset key={p.code} className="rounded-lg border border-border p-3">
              <legend className="px-1 text-sm font-medium">{p.name}</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {models.map((m) => {
                  const list = g.values.plans?.[p.code]?.models ?? [];
                  const checked = !list.length || list.includes(m.id);
                  return (
                    <label key={m.id} className="flex items-center gap-1.5 text-sm">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const cur = list.length ? list : ids;
                          const next = e.target.checked
                            ? [...new Set([...cur, m.id])]
                            : cur.filter((x) => x !== m.id);
                          g.setPath(
                            `plans.${p.code}.models`,
                            next.length === ids.length ? [] : next,
                          );
                        }}
                      />
                      {m.label}
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save models
          </Button>
        </CardFooter>
      </Card>
    </form>
  );
}

function ProvidersTab({ ai }) {
  const g = useGroup('ai', ai);
  return (
    <form
      onSubmit={(e) =>
        g.save(e, (v) => ({
          providers: v.providers,
          embeddingPrices: Object.fromEntries(
            Object.entries(v.embeddingPrices ?? {}).map(([k, x]) => [k, Number(x)]),
          ),
        }))
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>Provider connection</CardTitle>
          <CardDescription>
            Base URLs, API options and embedding models. Change these when a provider releases a new
            version.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-semibold">Anthropic</legend>
            <Field label="Base URL">
              {(a) => <Input {...a} {...g.bind('providers.anthropic.baseUrl')} />}
            </Field>
            <Field label="Effort" hint="Thinking depth: lower is faster and cheaper.">
              {(a) => (
                <Select {...a} {...g.bind('providers.anthropic.effort')}>
                  {['low', 'medium', 'high', 'xhigh', 'max'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Max output tokens">
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  {...g.bind('providers.anthropic.maxTokens', { type: 'number' })}
                />
              )}
            </Field>
            <Field label="Refusal fallback beta header">
              {(a) => <Input {...a} {...g.bind('providers.anthropic.serverFallbackBeta')} />}
            </Field>
          </fieldset>
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-semibold">OpenAI</legend>
            <Field label="Base URL">
              {(a) => <Input {...a} {...g.bind('providers.openai.baseUrl')} />}
            </Field>
            <Field label="Max output tokens">
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  {...g.bind('providers.openai.maxTokens', { type: 'number' })}
                />
              )}
            </Field>
            <Field label="Embedding model">
              {(a) => <Input {...a} {...g.bind('providers.openai.embeddingModel')} />}
            </Field>
            <Field label="Embedding dimensions">
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  {...g.bind('providers.openai.embeddingDims', { type: 'number' })}
                />
              )}
            </Field>
            <Field label="Moderation model">
              {(a) => <Input {...a} {...g.bind('providers.openai.moderationModel')} />}
            </Field>
          </fieldset>
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-semibold">Voyage AI</legend>
            <Field label="Base URL">
              {(a) => <Input {...a} {...g.bind('providers.voyage.baseUrl')} />}
            </Field>
            <Field label="Embedding model">
              {(a) => <Input {...a} {...g.bind('providers.voyage.embeddingModel')} />}
            </Field>
            <Field label="Embedding dimensions">
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  {...g.bind('providers.voyage.embeddingDims', { type: 'number' })}
                />
              )}
            </Field>
          </fieldset>
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-sm font-semibold">
              Embedding prices (USD per 1M tokens)
            </legend>
            {Object.keys(g.values.embeddingPrices ?? {}).map((k) => (
              <Field key={k} label={k}>
                {(a) => (
                  <Input
                    {...a}
                    type="number"
                    step="0.001"
                    value={g.values.embeddingPrices[k]}
                    onChange={(e) => g.setPath(`embeddingPrices.${k}`, e.target.value)}
                  />
                )}
              </Field>
            ))}
          </fieldset>
          <Alert>
            Changing the embedding model re-indexes knowledge in the background the next time each
            assistant is used.
          </Alert>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save providers
          </Button>
        </CardFooter>
      </Card>
    </form>
  );
}

function PromptTab({ ai }) {
  const g = useGroup('ai', ai);
  return (
    <form
      onSubmit={(e) =>
        g.save(e, (v) => ({
          promptBase: v.promptBase,
          retrieval: Object.fromEntries(
            Object.entries(v.retrieval).map(([k, x]) => [k, Number(x)]),
          ),
          moderation: v.moderation,
        }))
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>Prompt & safety</CardTitle>
          <CardDescription>
            The base system prompt every assistant starts from. {'{{business}}'} is replaced with
            the business name.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Base system prompt" error={g.errors.promptBase}>
            {(a) => (
              <Textarea {...a} {...g.bind('promptBase')} rows={10} className="font-mono text-xs" />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="Sources per answer">
              {(a) => <Input {...a} type="number" {...g.bind('retrieval.topK')} />}
            </Field>
            <Field label="Keyword candidates">
              {(a) => <Input {...a} type="number" {...g.bind('retrieval.candidates')} />}
            </Field>
            <Field label="Full vector scan up to (chunks)">
              {(a) => <Input {...a} type="number" {...g.bind('retrieval.fullScanMaxChunks')} />}
            </Field>
            <Field label="Default confidence threshold">
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  {...g.bind('retrieval.confidenceThreshold')}
                />
              )}
            </Field>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Use OpenAI moderation when available</p>
              <p className="text-sm text-muted-foreground">
                Free; falls back to the built-in word list.
              </p>
            </div>
            <Switch
              checked={Boolean(g.values.moderation?.useProvider)}
              onChange={(v) => g.setPath('moderation.useProvider', v)}
              label="Provider moderation"
            />
          </div>
          <Field label="Extra blocked words" hint="Comma separated">
            {(a) => (
              <Input
                {...a}
                value={(g.values.moderation?.extraBlockedWords ?? []).join(', ')}
                onChange={(e) =>
                  g.setPath(
                    'moderation.extraBlockedWords',
                    e.target.value
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean),
                  )
                }
              />
            )}
          </Field>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </Card>
    </form>
  );
}

function UsageTab() {
  const { data, isLoading } = useQuery({
    queryKey: ['admin-ai-usage'],
    queryFn: () => api.get('/admin/ai/usage?days=30'),
  });
  if (isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const capPct = data.dailyCapMicros
    ? Math.min(100, (data.platformTodayMicros / data.dailyCapMicros) * 100)
    : 0;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Platform spend today"
          value={usd(data.platformTodayMicros)}
          hint={
            data.dailyCapMicros
              ? `${Math.round(capPct)}% of ${usd(data.dailyCapMicros)} cap`
              : 'No daily cap'
          }
          icon={DollarSign}
        />
        <Stat
          label="Platform spend this month"
          value={usd(data.platformMonthMicros)}
          icon={DollarSign}
        />
        <Stat
          label="Replies on platform key (30d)"
          value={formatNumber(data.series.reduce((a, s) => a + s.platformCalls, 0))}
        />
        <Stat
          label="Calls on own keys (30d)"
          value={formatNumber(data.series.reduce((a, s) => a + s.ownCalls, 0))}
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Platform-key cost per day</CardTitle>
          <CardDescription>AI cost vs revenue margins arrive with billing.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="h-60">
            <ResponsiveContainer>
              <AreaChart
                data={data.series.map((s) => ({ ...s, usd: s.platformCostMicros / 1e6 }))}
                margin={{ top: 4, right: 8, left: -12, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="date"
                  tickFormatter={(d) => d.slice(5)}
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickLine={false}
                  axisLine={false}
                  interval={6}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `$${v}`}
                />
                <Tooltip
                  formatter={(v) => `$${Number(v).toFixed(2)}`}
                  contentStyle={{
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Area
                  isAnimationActive={false}
                  type="monotone"
                  dataKey="usd"
                  name="Cost"
                  stroke="var(--primary)"
                  fill="var(--primary)"
                  fillOpacity={0.15}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>By model (this month)</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <THead>
                <tr>
                  <TH>Model</TH>
                  <TH>Key</TH>
                  <TH className="text-right">Calls</TH>
                  <TH className="text-right">Cost</TH>
                </tr>
              </THead>
              <TBody>
                {data.byModel.map((m, i) => (
                  <TR key={i}>
                    <TD className="font-medium">{m.model}</TD>
                    <TD>
                      <Badge variant={m.keySource === 'own' ? 'success' : 'secondary'}>
                        {m.keySource}
                      </Badge>
                    </TD>
                    <TD className="text-right">{formatNumber(m.calls)}</TD>
                    <TD className="text-right">{usd(m.costMicros)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Top workspaces on the platform key</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <THead>
                <tr>
                  <TH>Workspace</TH>
                  <TH className="text-right">Calls</TH>
                  <TH className="text-right">Cost</TH>
                </tr>
              </THead>
              <TBody>
                {data.topWorkspaces.map((w) => (
                  <TR key={w.id}>
                    <TD className="font-medium">{w.name}</TD>
                    <TD className="text-right">{formatNumber(w.calls)}</TD>
                    <TD className="text-right">{usd(w.costMicros)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function AdminAi() {
  const [tab, setTab] = useState('access');
  const settings = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => api.get('/admin/settings'),
  });
  const plans = useQuery({ queryKey: ['admin-plans'], queryFn: () => api.get('/admin/plans') });
  return (
    <div>
      <PageHeader
        title="AI"
        description="Platform keys, who may use them, models and prices, and what it all costs."
      />
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'access', label: 'Keys & access' },
          { value: 'models', label: 'Models & prices' },
          { value: 'providers', label: 'Providers' },
          { value: 'prompt', label: 'Prompt & safety' },
          { value: 'usage', label: 'Usage & cost' },
        ]}
      />
      {settings.error ? (
        <ErrorState error={settings.error} onRetry={settings.refetch} />
      ) : settings.isLoading || plans.isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          {tab === 'access' && (
            <AccessTab
              ai={settings.data.settings.ai}
              secrets={settings.data.secrets}
              plans={plans.data.plans}
            />
          )}
          {tab === 'models' && (
            <ModelsTab ai={settings.data.settings.ai} plans={plans.data.plans} />
          )}
          {tab === 'providers' && <ProvidersTab ai={settings.data.settings.ai} />}
          {tab === 'prompt' && <PromptTab ai={settings.data.settings.ai} />}
          {tab === 'usage' && <UsageTab />}
        </>
      )}
    </div>
  );
}
