import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, FileSearch, Sparkles } from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Select } from '@/components/ui/form';
import { Alert, Badge, EmptyState, Skeleton } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { Score, Severity, busy, scoreTone } from './common';

const CATS = {
  content: 'Content',
  technical: 'Technical',
  links: 'Links',
  structured: 'Structured data',
  social: 'Social sharing',
  mobile: 'Mobile',
  speed: 'Speed',
};

const FIXES = [
  ['meta_description', 'Meta description', 'A ready-to-paste description for a page.'],
  ['alt_text', 'Image alt text', 'Short descriptions for images that have none.'],
  ['local_business', 'LocalBusiness schema', 'Your name, phone, address and hours for Google.'],
  ['faq_schema', 'FAQ schema', 'Built from your assistant’s questions and answers.'],
];

function Issue({ i }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="py-3">
      <button
        type="button"
        className="flex w-full items-start gap-3 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Severity value={i.severity} />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{i.title}</span>
          {i.count > 1 && <span className="text-muted-foreground"> · {i.count}</span>}
          <span className="block text-sm text-muted-foreground">{CATS[i.category]}</span>
        </span>
        <ChevronDown
          className={cn('mt-1 size-4 shrink-0 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open && (
        <div className="mt-2 space-y-2 pl-1 text-sm sm:pl-[4.5rem]">
          {i.detail && <p className="text-muted-foreground">{i.detail}</p>}
          <p>
            <span className="font-medium">How to fix: </span>
            {i.fix}
          </p>
          {i.urls.length > 0 && (
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {i.urls.slice(0, 10).map((u) => (
                <li key={u} className="truncate">
                  {u}
                </li>
              ))}
              {i.urls.length > 10 && <li>…and {i.urls.length - 10} more</li>}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function FixDialog({ kind, site, pages, onClose }) {
  const { workspace } = useWorkspace();
  const [url, setUrl] = useState(pages[0]?.url ?? site.homeUrl);
  const gen = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/toolkit/sites/${site.id}/fixes`, {
        kind,
        ...(['meta_description', 'alt_text', 'faq_schema'].includes(kind) ? { url } : {}),
      }),
    onError: (e) => toast.error(e.message),
  });
  const fix = gen.data?.fix;
  const label = FIXES.find((f) => f[0] === kind)[1];
  return (
    <Dialog
      open
      onClose={onClose}
      title={label}
      size="lg"
      description="Check it reads right, then paste it into your website."
    >
      <div className="space-y-4">
        {kind !== 'local_business' && pages.length > 0 && (
          <Field label="Page">
            {(p) => (
              <Select {...p} value={url} onChange={(e) => setUrl(e.target.value)}>
                {pages
                  .filter((pg) => kind !== 'alt_text' || pg.imgsMissingAlt > 0)
                  .map((pg) => (
                    <option key={pg.url} value={pg.url}>
                      {pg.title || pg.url}
                    </option>
                  ))}
              </Select>
            )}
          </Field>
        )}
        <Button onClick={() => gen.mutate()} loading={gen.isPending}>
          <Sparkles className="size-4" /> {fix ? 'Write another' : 'Write it for me'}
        </Button>
        {fix?.items && (
          <ul className="space-y-2 text-sm">
            {fix.items.map((it) => (
              <li key={it.src} className="rounded-md border border-border p-2">
                <p className="truncate text-xs text-muted-foreground">{it.src}</p>
                <div className="flex items-center gap-2">
                  <p className="min-w-0 flex-1">{it.alt}</p>
                  <CopyButton text={it.alt} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {fix?.code && (
          <div className="space-y-2">
            <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap break-all">
              {fix.code}
            </pre>
            <CopyButton text={fix.code} label="Copy code" />
            {fix.note && <p className="text-sm text-muted-foreground">{fix.note}</p>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export default function SeoPanel({ site, audits }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [fix, setFix] = useState(null);
  const latest = audits.find((a) => a.status === 'done');
  const running = busy(audits[0]);
  const detail = useQuery({
    queryKey: ['toolkit-audit', workspace.id, latest?.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/audits/${latest.id}`),
    enabled: Boolean(latest),
  });
  const run = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/toolkit/sites/${site.id}/audits`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['toolkit-site', workspace.id, site.id] }),
    onError: (e) => toast.error(e.message),
  });
  const a = detail.data?.audit;
  const history = audits
    .filter((x) => x.status === 'done' && x.score != null)
    .slice()
    .reverse()
    .map((x) => ({ at: formatDate(x.createdAt), score: x.score }));

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-4">
          <Score value={latest?.score} label="SEO score" size="lg" />
          <div className="min-w-0 flex-1 basis-56">
            <p className="font-semibold">
              {running
                ? 'Checking your website…'
                : latest
                  ? `Checked ${formatDate(latest.createdAt)}`
                  : 'No audit yet'}
            </p>
            <p className="text-sm text-muted-foreground">
              {latest
                ? `${latest.pagesScanned} page${latest.pagesScanned === 1 ? '' : 's'} scanned${latest.scope === 'basic' ? ' (homepage only until you verify)' : ''}.`
                : 'Find out what’s holding your website back on Google.'}
            </p>
          </div>
          <Button onClick={() => run.mutate()} loading={run.isPending || running}>
            <FileSearch className="size-4" /> {latest ? 'Run again' : 'Run SEO audit'}
          </Button>
        </div>
        {audits[0]?.status === 'failed' && (
          <Alert variant="warning" className="mt-3" title="The last audit didn’t finish">
            {audits[0].error}
          </Alert>
        )}
        {a?.scores && (
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {Object.entries(a.scores).map(([k, v]) => (
              <div key={k} className="rounded-lg border border-border p-2 text-center">
                <p className={cn('text-xl font-semibold tabular-nums', scoreTone(v))}>{v}</p>
                <p className="text-xs text-muted-foreground">{CATS[k]}</p>
              </div>
            ))}
          </div>
        )}
      </Card>

      {!latest && !running && (
        <EmptyState
          icon={FileSearch}
          title="Run your first SEO audit"
          description="It takes about a minute. You’ll get a score and a to-do list in plain English."
        />
      )}
      {latest && !a && <Skeleton className="h-64" />}

      {a && (
        <>
          {a.vitals && (
            <Card>
              <CardHeader>
                <CardTitle>Speed on phones</CardTitle>
                <CardDescription>
                  From Google PageSpeed Insights
                  {a.vitals.demo && (
                    <Badge variant="secondary" className="ml-2">
                      Sample data
                    </Badge>
                  )}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Performance', a.vitals.performance, ''],
                  [
                    'Main content (LCP)',
                    (a.vitals.field?.lcpMs ?? a.vitals.lab?.lcpMs) != null
                      ? ((a.vitals.field?.lcpMs ?? a.vitals.lab.lcpMs) / 1000).toFixed(1)
                      : null,
                    ' s',
                  ],
                  [
                    'Layout shift (CLS)',
                    (a.vitals.field?.cls ?? a.vitals.lab?.cls)?.toFixed?.(2) ?? null,
                    '',
                  ],
                  ['Tap response (INP)', a.vitals.field?.inpMs ?? null, ' ms'],
                ].map(([l, v, unit]) => (
                  <div key={l} className="rounded-lg bg-muted/50 p-3">
                    <p className="text-xs text-muted-foreground">{l}</p>
                    <p className="text-lg font-semibold tabular-nums">
                      {v == null ? '–' : `${v}${unit}`}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle>What to fix</CardTitle>
              <CardDescription>
                {a.issues.length
                  ? 'Most important first. Tap a problem to see how to fix it.'
                  : 'Nothing to fix. Nice work!'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-border">
                {a.issues.map((i) => (
                  <Issue key={i.code} i={i} />
                ))}
              </ul>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Let AI write the fixes</CardTitle>
              <CardDescription>
                Copy-and-paste code built from your business details.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              {FIXES.map(([k, l, d]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFix(k)}
                  className="flex items-start gap-3 rounded-lg border border-border p-3 text-left hover:border-primary/50 hover:bg-primary/5"
                >
                  <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0">
                    <span className="block font-medium">{l}</span>
                    <span className="block text-sm text-muted-foreground">{d}</span>
                  </span>
                </button>
              ))}
            </CardContent>
          </Card>
          {history.length > 1 && (
            <Card>
              <CardHeader>
                <CardTitle>Score history</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-48">
                  <ResponsiveContainer>
                    <LineChart data={history} margin={{ top: 4, right: 8, left: -20, bottom: 0 }}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--border)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="at"
                        tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        domain={[0, 100]}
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
                      <Line
                        type="monotone"
                        dataKey="score"
                        name="SEO score"
                        stroke="var(--primary)"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                        isAnimationActive={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
      {fix && (
        <FixDialog kind={fix} site={site} pages={a?.pages ?? []} onClose={() => setFix(null)} />
      )}
    </div>
  );
}
