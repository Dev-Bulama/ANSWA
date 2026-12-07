import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, EmptyState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { CopyButton } from '@/pages/app/channels/common';
import { Score, Severity, busy } from './common';

const CATS = {
  headers: 'Security headers',
  tls: 'HTTPS & certificate',
  content: 'Mixed content',
  exposure: 'Exposed files',
  cms: 'Website software',
  reputation: 'Blacklists',
  email: 'Email security',
};
const SERVERS = [
  { value: 'hpanel', label: 'Hostinger' },
  { value: 'apache', label: 'Apache / .htaccess' },
  { value: 'nginx', label: 'Nginx' },
  { value: 'cloudflare', label: 'Cloudflare' },
];

function ServerFixes({ fixes }) {
  const options = SERVERS.filter((s) => fixes[s.value]);
  const [server, setServer] = useState(options[0]?.value);
  if (!options.length) return null;
  return (
    <div className="space-y-2">
      <Tabs tabs={options} value={server} onChange={setServer} />
      <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs whitespace-pre">
        {fixes[server]}
      </pre>
      <CopyButton text={fixes[server]} label="Copy" />
    </div>
  );
}

function Finding({ f }) {
  const [open, setOpen] = useState(false);
  const expandable = f.detail || f.fix || f.fixes;
  return (
    <li className="py-3">
      <button
        type="button"
        className="flex w-full items-start gap-3 text-left disabled:cursor-default"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => setOpen(!open)}
      >
        <Severity value={f.severity} />
        <span className="min-w-0 flex-1 font-medium">{f.title}</span>
        {expandable && (
          <ChevronDown
            className={cn('mt-1 size-4 shrink-0 transition-transform', open && 'rotate-180')}
            aria-hidden
          />
        )}
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-sm sm:pl-[4.5rem]">
          {f.detail && (
            <p className="whitespace-pre-line break-words text-muted-foreground">{f.detail}</p>
          )}
          {f.fix && (
            <p>
              <span className="font-medium">How to fix: </span>
              {f.fix}
            </p>
          )}
          {f.fixes && <ServerFixes fixes={f.fixes} />}
        </div>
      )}
    </li>
  );
}

export default function SecurityPanel({ site, scans }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const latest = scans.find((s) => s.status === 'done');
  const running = busy(scans[0]);
  const detail = useQuery({
    queryKey: ['toolkit-scan', workspace.id, latest?.id],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/scans/${latest.id}`),
    enabled: Boolean(latest),
  });
  const run = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/toolkit/sites/${site.id}/scans`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['toolkit-site', workspace.id, site.id] }),
    onError: (e) => toast.error(e.message),
  });
  const s = detail.data?.scan;
  const groups = s
    ? Object.keys(CATS)
        .map((c) => [c, s.findings.filter((f) => f.category === c)])
        .filter(([, list]) => list.length)
    : [];
  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-4">
          <Score value={latest?.score} grade={latest?.grade} label="Security" size="lg" />
          <div className="min-w-0 flex-1 basis-56">
            <p className="font-semibold">
              {running
                ? 'Scanning…'
                : latest
                  ? `Scanned ${formatDate(latest.createdAt)}`
                  : 'No scan yet'}
            </p>
            <p className="text-sm text-muted-foreground">
              A gentle, read-only check of what any visitor can see. We never try to break in.
            </p>
          </div>
          <Button onClick={() => run.mutate()} loading={run.isPending || running}>
            <ShieldCheck className="size-4" /> {latest ? 'Scan again' : 'Run security scan'}
          </Button>
        </div>
        {scans[0]?.status === 'failed' && (
          <Alert variant="warning" className="mt-3" title="The last scan didn’t finish">
            {scans[0].error}
          </Alert>
        )}
      </Card>
      {!latest && !running && (
        <EmptyState
          icon={ShieldCheck}
          title="Check your website’s security"
          description="Headers, certificate, exposed files, outdated software, blacklists and email records, with step-by-step fixes."
        />
      )}
      {latest && !s && <Skeleton className="h-64" />}
      {s && (
        <>
          {s.plan && (
            <Card>
              <CardHeader>
                <CardTitle>Your action plan</CardTitle>
                <CardDescription>Most urgent first.</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="whitespace-pre-line text-sm leading-relaxed">{s.plan}</p>
              </CardContent>
            </Card>
          )}
          {groups.map(([c, list]) => (
            <Card key={c}>
              <CardHeader>
                <CardTitle>{CATS[c]}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="divide-y divide-border">
                  {list.map((f) => (
                    <Finding key={f.code} f={f} />
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </>
      )}
    </div>
  );
}
