import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Legend,
} from 'recharts';
import { CheckCircle2, KeyRound, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatNumber, timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';

const PROVIDERS = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    hint: 'Starts with sk-ant-. Create one at console.anthropic.com → API keys.',
    placeholder: 'sk-ant-…',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    hint: 'Starts with sk-. Create one at platform.openai.com → API keys. Also powers meaning-based search and images.',
    placeholder: 'sk-…',
  },
  {
    id: 'voyage',
    label: 'Voyage AI (embeddings)',
    hint: 'Optional. Meaning-based search for Claude-only setups. Starts with pa-.',
    placeholder: 'pa-…',
  },
];

const usd = (micros) => `$${(micros / 1e6).toFixed(micros && micros < 1e5 ? 4 : 2)}`;

function KeyDialog({ provider, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.put(`/w/${workspace.id}/ai/keys/${provider.id}`, { key });
      toast.success(`${provider.label} key verified and saved`, { description: r.detail });
      qc.invalidateQueries({ queryKey: ['ai-keys', workspace.id] });
      qc.invalidateQueries({ queryKey: ['ai-usage', workspace.id] });
      qc.invalidateQueries({ queryKey: ['bot'] });
      onClose();
    } catch (e) {
      setError(e.fields?.key ?? e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Add your ${provider.label} key`}
      description="We test it with the provider, encrypt it, and only ever show the last 4 characters."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} loading={busy} disabled={key.trim().length < 10}>
            Verify & save
          </Button>
        </>
      }
    >
      <Field label="API key" hint={provider.hint} error={error}>
        {(a) => (
          <Input
            {...a}
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={provider.placeholder}
            autoComplete="off"
            autoFocus
          />
        )}
      </Field>
    </Dialog>
  );
}

export default function AiSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [adding, setAdding] = useState(null);
  const keys = useQuery({
    queryKey: ['ai-keys', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/ai/keys`),
    enabled: canManage,
  });
  const usage = useQuery({
    queryKey: ['ai-usage', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/ai/usage?days=30`),
  });
  const remove = async (k) => {
    await api.del(`/w/${workspace.id}/ai/keys/${k.id}`);
    toast.success('Key removed');
    qc.invalidateQueries({ queryKey: ['ai-keys', workspace.id] });
  };
  const u = usage.data;
  const q = u?.platformKey?.quota;
  const msgPct = q?.messages?.limit ? Math.min(100, (q.messages.used / q.messages.limit) * 100) : 0;
  return (
    <>
      {canManage && (
        <Card>
          <CardHeader>
            <CardTitle>Your AI keys</CardTitle>
            <CardDescription>
              Use your own provider account: you pay the provider directly and there’s no message
              quota. Without a key, replies use the platform key and count towards your plan.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {keys.isLoading ? (
              <Skeleton className="h-32" />
            ) : (
              PROVIDERS.map((p) => {
                const k = keys.data?.keys?.find((x) => x.provider === p.id);
                return (
                  <div
                    key={p.id}
                    className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3"
                  >
                    <KeyRound className="size-5 text-muted-foreground" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{p.label}</p>
                      <p className="text-xs text-muted-foreground">
                        {k ? (
                          <>
                            <span className="font-mono">{k.hint}</span> · checked{' '}
                            {timeAgo(k.validatedAt)}
                          </>
                        ) : (
                          'Not added'
                        )}
                        {k?.lastError && <span className="text-danger"> · {k.lastError}</span>}
                      </p>
                    </div>
                    {k &&
                      (k.status === 'valid' ? (
                        <Badge variant="success">
                          <CheckCircle2 className="size-3" /> Working
                        </Badge>
                      ) : (
                        <Badge variant="danger">
                          <XCircle className="size-3" /> Rejected
                        </Badge>
                      ))}
                    <Button size="sm" variant="outline" onClick={() => setAdding(p)}>
                      {k ? 'Replace' : 'Add key'}
                    </Button>
                    {k && (
                      <Button size="sm" variant="ghost" onClick={() => remove(k)}>
                        Remove
                      </Button>
                    )}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Platform AI allowance</CardTitle>
          <CardDescription>
            Included with your plan when you don’t use your own key. Resets on the 1st of each
            month.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {usage.isLoading ? (
            <Skeleton className="h-16" />
          ) : usage.error ? (
            <ErrorState error={usage.error} onRetry={usage.refetch} />
          ) : (
            <>
              {!u.platformKey.allowed && <Alert variant="warning" title={u.platformKey.reason} />}
              {u.platformKey.allowed && q.trial && (
                <Alert
                  variant={q.trial.daysLeft <= 2 ? 'warning' : 'info'}
                  title={`Free trial of the built-in AI: ${q.trial.daysLeft} ${q.trial.daysLeft === 1 ? 'day' : 'days'} left`}
                >
                  Add your own key above to keep your assistant answering after{' '}
                  {formatDate(q.trial.endsAt)}, or choose a paid plan.
                </Alert>
              )}
              <div>
                <div className="mb-1 flex justify-between text-sm">
                  <span>AI messages this month</span>
                  <span className="font-medium">
                    {formatNumber(q.messages.used)} of {formatNumber(q.messages.limit)}
                  </span>
                </div>
                <div
                  className="h-2.5 rounded-full bg-muted"
                  role="progressbar"
                  aria-valuenow={Math.round(msgPct)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Messages used"
                >
                  <div
                    className={`h-2.5 rounded-full ${msgPct > 90 ? 'bg-danger' : msgPct > 75 ? 'bg-warning' : 'bg-primary'}`}
                    style={{ width: `${Math.max(1, msgPct)}%` }}
                  />
                </div>
              </div>
              {q.spend.capMicros && (
                <p className="text-sm text-muted-foreground">
                  Platform AI spend this month: {usd(q.spend.usedMicros)} of{' '}
                  {usd(q.spend.capMicros)} cap.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Usage, last 30 days</CardTitle>
          <CardDescription>
            {u
              ? `${formatNumber(u.totals.messages)} AI replies · ${formatNumber(u.totals.tokens)} tokens · about ${usd(u.totals.costMicros)} in provider costs`
              : ' '}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {u && (
            <div className="h-56 w-full">
              <ResponsiveContainer>
                <BarChart data={u.series} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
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
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      background: 'var(--card)',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar
                    isAnimationActive={false}
                    dataKey="messagesPlatform"
                    name="Platform key"
                    stackId="m"
                    fill="var(--primary)"
                    radius={[0, 0, 0, 0]}
                  />
                  <Bar
                    isAnimationActive={false}
                    dataKey="messagesOwn"
                    name="Your key"
                    stackId="m"
                    fill="var(--success)"
                    radius={[3, 3, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          {u?.byModel?.length > 0 && (
            <div className="mt-4">
              <Table>
                <THead>
                  <tr>
                    <TH>Model</TH>
                    <TH>Used for</TH>
                    <TH className="text-right">Calls</TH>
                    <TH className="hidden text-right sm:table-cell">Tokens</TH>
                    <TH className="text-right">Est. cost</TH>
                  </tr>
                </THead>
                <TBody>
                  {u.byModel.map((m) => (
                    <TR key={`${m.provider}-${m.model}-${m.kind}`}>
                      <TD className="font-medium">
                        {m.model} {m.provider === 'mock' && <Badge variant="warning">Demo</Badge>}
                      </TD>
                      <TD className="text-muted-foreground">
                        {m.kind === 'chat' ? 'Replies' : m.kind === 'embed' ? 'Search' : m.kind}
                      </TD>
                      <TD className="text-right">{formatNumber(m.calls)}</TD>
                      <TD className="hidden text-right sm:table-cell">{formatNumber(m.tokens)}</TD>
                      <TD className="text-right">{usd(m.costMicros)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      {adding && <KeyDialog provider={adding} onClose={() => setAdding(null)} />}
    </>
  );
}
