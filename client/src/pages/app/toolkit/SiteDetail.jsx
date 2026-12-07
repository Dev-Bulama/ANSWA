import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, CheckCircle2, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Select } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { CopyButton } from '@/pages/app/channels/common';
import { Score, busy } from './common';
import SeoPanel from './SeoPanel';
import SecurityPanel from './SecurityPanel';
import { MonitorList } from './Monitors';

const METHODS = [
  { value: 'meta', label: 'HTML tag' },
  { value: 'dns', label: 'DNS record' },
  { value: 'file', label: 'Upload a file' },
];

function Code({ children }) {
  return (
    <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs leading-relaxed whitespace-pre-wrap break-all">
      {children}
    </pre>
  );
}

function Verify({ site }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [method, setMethod] = useState('meta');
  const [result, setResult] = useState(null);
  const v = site.verification;
  const check = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/toolkit/sites/${site.id}/verify`, { method }),
    onSuccess: (r) => {
      setResult(r);
      if (r.verified) {
        toast.success(`${site.domain} is verified`);
        qc.invalidateQueries({ queryKey: ['toolkit-site', workspace.id, site.id] });
        qc.invalidateQueries({ queryKey: ['toolkit', workspace.id] });
      }
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Prove you own {site.domain}</CardTitle>
        <CardDescription>
          We only monitor and security-scan websites you own. Pick whichever way is easiest: it
          takes about two minutes.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs tabs={METHODS} value={method} onChange={setMethod} />
        {method === 'meta' && (
          <div className="space-y-2 text-sm">
            <p>
              Paste this into the <code>&lt;head&gt;</code> of your homepage. On WordPress, use your
              SEO plugin’s “Webmaster tools” box or a “header code” plugin; on Wix and Shopify, look
              for “Custom code” or “theme.liquid”.
            </p>
            <Code>{v.meta}</Code>
            <CopyButton text={v.meta} label="Copy tag" />
          </div>
        )}
        {method === 'dns' && (
          <div className="space-y-2 text-sm">
            <p>
              Add a TXT record where you manage your domain (Cloudflare, Hostinger, your registrar):
            </p>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">Type</dt>
              <dd>TXT</dd>
              <dt className="text-muted-foreground">Name / Host</dt>
              <dd className="break-all">@ (or {v.txtName})</dd>
              <dt className="text-muted-foreground">Value</dt>
              <dd className="break-all font-mono text-xs">{v.txtValue}</dd>
            </dl>
            <CopyButton text={v.txtValue} label="Copy value" />
          </div>
        )}
        {method === 'file' && (
          <div className="space-y-2 text-sm">
            <p>Create a plain text file containing only this code:</p>
            <Code>{v.fileBody}</Code>
            <p>
              Upload it so it opens at{' '}
              <span className="break-all font-mono text-xs">{v.fileUrl}</span>
            </p>
            <CopyButton text={v.fileBody} label="Copy code" />
          </div>
        )}
        {result && !result.verified && (
          <Alert variant="warning" title="Not verified yet">
            {result.error}
          </Alert>
        )}
        <Button onClick={() => check.mutate()} loading={check.isPending}>
          <ShieldCheck className="size-4" /> Verify now
        </Button>
      </CardContent>
    </Card>
  );
}

function Schedules({ site }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (patch) => api.patch(`/w/${workspace.id}/toolkit/sites/${site.id}`, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['toolkit-site', workspace.id, site.id] });
      toast.success('Saved');
    },
    onError: (e) => toast.error(e.message),
  });
  const opts = [
    ['off', 'Off'],
    ['weekly', 'Every week'],
    ['monthly', 'Every month'],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Automatic re-checks</CardTitle>
        <CardDescription>
          We’ll tell you if your score drops or a serious problem appears.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field label="SEO audit">
          {(p) => (
            <Select
              {...p}
              value={site.seoSchedule}
              onChange={(e) => save.mutate({ seoSchedule: e.target.value })}
            >
              {opts.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Security scan">
          {(p) => (
            <Select
              {...p}
              value={site.securitySchedule}
              onChange={(e) => save.mutate({ securitySchedule: e.target.value })}
            >
              {opts.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </CardContent>
    </Card>
  );
}

export default function SiteDetail() {
  const { workspace } = useWorkspace();
  const { siteId, tab = 'overview' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [removing, setRemoving] = useState(false);
  const q = useQuery({
    queryKey: ['toolkit-site', workspace.id, siteId],
    queryFn: () => api.get(`/w/${workspace.id}/toolkit/sites/${siteId}`),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d && (busy(d.audits[0]) || busy(d.scans[0])) ? 2500 : false;
    },
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/toolkit/sites/${siteId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['toolkit', workspace.id] });
      nav(wsPath(workspace, 'toolkit'));
    },
  });
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="mx-auto h-64 max-w-5xl" />;
  const { site, audits, scans, monitors } = q.data;
  const go = (t) =>
    nav(wsPath(workspace, `toolkit/sites/${site.id}${t === 'overview' ? '' : `/${t}`}`));
  const lastScan = scans.find((s) => s.status === 'done');
  return (
    <div className="mx-auto max-w-5xl">
      <Link
        to={wsPath(workspace, 'toolkit')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Website Toolkit
      </Link>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 flex-1 basis-full truncate text-2xl sm:basis-auto font-semibold tracking-tight">
          {site.domain}
        </h1>
        {site.simulated && (
          <Badge
            variant="secondary"
            title="Demo data: checks run against a simulated copy of this website"
          >
            Sample website
          </Badge>
        )}
        {site.verified && (
          <span className="inline-flex items-center gap-1 text-sm text-success">
            <CheckCircle2 className="size-4" aria-hidden /> Verified
          </span>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label="Remove website"
          onClick={() => setRemoving(true)}
        >
          <Trash2 className="size-4" />
        </Button>
      </div>
      <Tabs
        className="mb-5"
        value={tab}
        onChange={go}
        tabs={[
          { value: 'overview', label: 'Overview' },
          { value: 'seo', label: 'SEO' },
          { value: 'security', label: 'Security' },
          { value: 'monitors', label: 'Monitors', count: monitors.length || null },
        ]}
      />
      {tab === 'overview' && (
        <div className="space-y-4">
          <Card className="p-5">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => go('seo')}
                className="rounded-lg p-1 hover:bg-muted"
              >
                <Score value={site.seoScore} label="SEO score" size="lg" />
              </button>
              <button
                type="button"
                onClick={() => go('security')}
                className="rounded-lg p-1 hover:bg-muted"
              >
                <Score
                  value={site.securityScore}
                  grade={lastScan?.grade}
                  label="Security"
                  size="lg"
                />
              </button>
              <button
                type="button"
                onClick={() => go('monitors')}
                className="flex flex-col items-center justify-center gap-1 rounded-lg p-1 hover:bg-muted"
              >
                <span className="text-2xl font-semibold tabular-nums">
                  {monitors.filter((m) => m.state === 'up').length}/{monitors.length}
                </span>
                <span className="text-xs text-muted-foreground">Monitors up</span>
              </button>
            </div>
            {audits[0] && (
              <p className="mt-3 text-center text-xs text-muted-foreground">
                Last SEO audit {formatDate(audits[0].createdAt)}
              </p>
            )}
          </Card>
          {!site.verified ? <Verify site={site} /> : <Schedules site={site} />}
        </div>
      )}
      {tab === 'seo' && <SeoPanel site={site} audits={audits} />}
      {tab === 'security' &&
        (site.verified ? <SecurityPanel site={site} scans={scans} /> : <Verify site={site} />)}
      {tab === 'monitors' &&
        (site.verified ? <MonitorList site={site} monitors={monitors} /> : <Verify site={site} />)}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title={`Remove ${site.domain}?`}
        description="Its audits, scans, monitors and history are deleted. Status pages stop showing its monitors."
        confirmLabel="Remove website"
        destructive
        loading={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
