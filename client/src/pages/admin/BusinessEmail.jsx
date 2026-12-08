import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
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
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { formatDate, timeAgo } from '@/lib/utils';
import { SecretField, useGroup } from './Settings';

const PROVIDERS = {
  resend: {
    label: 'Resend',
    inbound: true,
    secrets: [
      ['resend.apiKey', 'API key'],
      ['resend.webhookSecret', 'Webhook signing secret (whsec_…)'],
    ],
  },
  mailgun: {
    label: 'Mailgun',
    inbound: true,
    secrets: [
      ['mailgun.apiKey', 'API key'],
      ['mailgun.webhookKey', 'HTTP webhook signing key'],
    ],
  },
  postmark: {
    label: 'Postmark',
    inbound: true,
    secrets: [
      ['postmark.accountToken', 'Account API token'],
      ['postmark.serverToken', 'Server API token'],
      ['postmark.inboundPassword', 'Inbound webhook password (basic auth user “postmark”)'],
    ],
  },
  ses: {
    label: 'Amazon SES',
    inbound: false,
    secrets: [['ses.secretAccessKey', 'Secret access key']],
  },
  brevo: { label: 'Brevo', inbound: false, secrets: [['brevo.apiKey', 'API key']] },
};

function ProvidersCard({ settings, secrets, status, brevoEventsUrl }) {
  const g = useGroup('businessEmail', settings);
  const [testing, setTesting] = useState(null);
  const test = async (p) => {
    setTesting(p);
    try {
      const r = await api.post(`/admin/email/providers/${p}/test`);
      toast.success(r.detail ?? 'Connected');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setTesting(null);
    }
  };
  const origin = window.location.origin;
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (v) => ({
            sendingProvider: v.sendingProvider,
            inboundProvider: v.inboundProvider,
            providers: {
              ses: { region: v.providers.ses.region, accessKeyId: v.providers.ses.accessKeyId },
            },
            dmarcReportAddress: v.dmarcReportAddress ?? '',
          }))
        }
      >
        <CardHeader>
          <CardTitle>Providers</CardTitle>
          <CardDescription>
            One provider sends for every business domain and one receives. New domains use the
            current choice; existing domains keep the provider they were set up with. “Mock” is Demo
            Mode (nothing leaves the server). Businesses whose mail is already at a host (Hostinger,
            Zoho, Titan, Google, Microsoft) don’t need these: they pick “Use my mailbox provider”
            and connect their mailboxes on the domain page, which sends and receives through their
            own host.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Sending provider">
              {(a) => (
                <Select {...a} {...g.bind('sendingProvider')}>
                  <option value="mock">Mock (Demo Mode)</option>
                  {Object.entries(PROVIDERS).map(([k, p]) => (
                    <option key={k} value={k}>
                      {p.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label="Receiving provider"
              hint="Cloudflare Email Routing is chosen per domain by the business."
            >
              {(a) => (
                <Select {...a} {...g.bind('inboundProvider')}>
                  <option value="mock">Mock (Demo Mode)</option>
                  {Object.entries(PROVIDERS)
                    .filter(([, p]) => p.inbound)
                    .map(([k, p]) => (
                      <option key={k} value={k}>
                        {p.label}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <Field
              label="DMARC report address"
              optional
              hint="Where the DMARC records we suggest send reports"
            >
              {(a) => (
                <Input
                  {...a}
                  type="email"
                  {...g.bind('dmarcReportAddress')}
                  placeholder="dmarc@yourplatform.com"
                />
              )}
            </Field>
          </div>
          {Object.entries(PROVIDERS).map(([k, p]) => {
            const ok = status.find((s) => s.name === k)?.configured;
            return (
              <div key={k} className="space-y-3 rounded-lg border border-border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="flex-1 font-medium">{p.label}</p>
                  {ok ? (
                    <Badge variant="success">Keys saved</Badge>
                  ) : (
                    <Badge variant="secondary">Not set up</Badge>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!ok}
                    loading={testing === k}
                    onClick={() => test(k)}
                  >
                    Test connection
                  </Button>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {p.secrets.map(([key, label]) => (
                    <SecretField
                      key={key}
                      secretKey={`businessEmail.${key}`}
                      label={label}
                      status={secrets[`businessEmail.${key}`]}
                    />
                  ))}
                  {k === 'ses' && (
                    <>
                      <Field label="Region">
                        {(a) => <Input {...a} {...g.bind('providers.ses.region')} />}
                      </Field>
                      <Field label="Access key ID">
                        {(a) => <Input {...a} {...g.bind('providers.ses.accessKeyId')} />}
                      </Field>
                    </>
                  )}
                </div>
                {p.inbound && (
                  <p className="break-all text-xs text-muted-foreground">
                    Inbound + event webhook:{' '}
                    <code>
                      {origin}/webhooks/email/{k}
                    </code>
                  </p>
                )}
                {k === 'brevo' && brevoEventsUrl && (
                  <p className="break-all text-xs text-muted-foreground">
                    Delivery events webhook (bounces, spam reports; keep it secret):{' '}
                    <code>{brevoEventsUrl}</code>
                  </p>
                )}
                {k === 'ses' && (
                  <p className="text-xs text-muted-foreground">
                    Amazon SES bounces and complaints aren’t received automatically yet: watch them
                    in the AWS console.
                  </p>
                )}
              </div>
            );
          })}
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/** Plain-words meaning of each incoming-mail result (D-103). */
const INBOUND_RESULTS = {
  received: ['Delivered to the inbox', 'success'],
  spam: ['Delivered, marked as spam', 'warning'],
  forwarded: ['Forwarded', 'success'],
  duplicate: ['Already received (repeat)', 'secondary'],
  rejected: ['Rejected: signature check failed', 'danger'],
  error: ['Failed while processing (the service will retry)', 'danger'],
  dropped_no_address: ['Dropped: no address or domain here matches the recipient', 'danger'],
  dropped_no_workspace: ['Dropped: the workspace was deleted', 'danger'],
  dropped_blocked: ['Dropped: the sender is on the block list', 'warning'],
};

function InboundLogCard({ log, url, provider }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Incoming mail log</CardTitle>
        <CardDescription>
          Every email the receiving provider passed to us, newest first. If you sent a test and
          nothing shows here, the provider never reached this server.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!log.length ? (
          <Alert variant="warning" title="No incoming mail has reached this server yet">
            <ol className="list-decimal space-y-1 pl-5">
              <li>
                The domain’s MX record points to the receiving provider (Business Email → the domain
                → DNS records shows it as Found).
              </li>
              <li>
                {provider === 'resend'
                  ? 'In Resend: Domains → your domain → turn on Receiving. Then Webhooks → Add endpoint with this URL and the event email.received, and paste its signing secret (whsec_…) above.'
                  : provider === 'mailgun'
                    ? 'In Mailgun the route is created for you when the domain is set up: Receiving → Routes should list it, sending to this URL. Paste the HTTP webhook signing key above.'
                    : provider === 'postmark'
                      ? 'In Postmark: your server → Default Inbound Stream → Settings → set the webhook URL to this URL with the user postmark and the inbound password above.'
                      : 'Point the provider’s inbound webhook at this URL.'}
                <code className="mt-1 block break-all">{url}</code>
              </li>
              <li>This server’s address (APP_URL) must be the public https address of the app.</li>
            </ol>
          </Alert>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {log.map((x, i) => {
              const [label, tone] = INBOUND_RESULTS[x.result] ?? [x.result, 'secondary'];
              return (
                <li key={i} className="space-y-1 p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={tone} className="whitespace-normal">
                      {label}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {x.provider} · {timeAgo(x.at)}
                    </span>
                  </div>
                  {(x.sender || x.recipient) && (
                    <p className="min-w-0 break-all text-xs text-muted-foreground">
                      {x.sender ? `From ${x.sender}` : ''}
                      {x.sender && x.recipient ? ' → ' : ''}
                      {x.recipient ? `to ${x.recipient}` : ''}
                    </p>
                  )}
                  {x.detail && <p className="break-all text-xs">{x.detail}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function LimitsCard({ settings }) {
  const g = useGroup('businessEmail', settings);
  const num = Number;
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (v) => ({
            warmup: String(v.warmupText ?? v.warmup.join(', '))
              .split(/[,\s]+/)
              .filter(Boolean)
              .map(num),
            hourlyShare: num(v.hourlyShare),
            checkIntervalMinutes: num(v.checkIntervalMinutes),
            inboundSpamScore: num(v.inboundSpamScore),
            autoReplyEveryDays: num(v.autoReplyEveryDays),
            abuse: {
              minSample: num(v.abuse.minSample),
              bounceRate: num(v.abuse.bounceRate),
              complaintRate: num(v.abuse.complaintRate),
              spikeFactor: num(v.abuse.spikeFactor),
              spikeMin: num(v.abuse.spikeMin),
              spamScore: num(v.abuse.spamScore),
            },
            attachments: { maxMb: num(v.attachments.maxMb) },
          }))
        }
      >
        <CardHeader>
          <CardTitle>Deliverability and abuse protection</CardTitle>
          <CardDescription>
            New domains warm up day by day (the plan’s daily limit applies after). Domains over
            these thresholds pause automatically and appear in the review queue.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <Field
            label="Warm-up: emails per day, day 1, 2, 3…"
            className="sm:col-span-3"
            error={g.errors.warmup}
          >
            {(a) => (
              <Input
                {...a}
                value={g.values.warmupText ?? (g.values.warmup ?? []).join(', ')}
                onChange={(e) => g.setPath('warmupText', e.target.value)}
              />
            )}
          </Field>
          <Field label="Hourly share of the daily limit">
            {(a) => <Input {...a} type="number" step="0.05" {...g.bind('hourlyShare')} />}
          </Field>
          <Field label="DNS check every (min)">
            {(a) => <Input {...a} type="number" {...g.bind('checkIntervalMinutes')} />}
          </Field>
          <Field label="Attachment limit (MB)">
            {(a) => <Input {...a} type="number" {...g.bind('attachments.maxMb')} />}
          </Field>
          <Field label="Pause above bounce rate">
            {(a) => <Input {...a} type="number" step="0.01" {...g.bind('abuse.bounceRate')} />}
          </Field>
          <Field label="Pause above complaint rate">
            {(a) => <Input {...a} type="number" step="0.001" {...g.bind('abuse.complaintRate')} />}
          </Field>
          <Field label="Minimum emails before judging">
            {(a) => <Input {...a} type="number" {...g.bind('abuse.minSample')} />}
          </Field>
          <Field label="Spike: × normal hourly volume">
            {(a) => <Input {...a} type="number" {...g.bind('abuse.spikeFactor')} />}
          </Field>
          <Field label="Spike: at least (emails/hour)">
            {(a) => <Input {...a} type="number" {...g.bind('abuse.spikeMin')} />}
          </Field>
          <Field label="Outgoing spam score that pauses">
            {(a) => <Input {...a} type="number" {...g.bind('abuse.spamScore')} />}
          </Field>
          <Field label="Incoming spam score → Spam folder">
            {(a) => <Input {...a} type="number" {...g.bind('inboundSpamScore')} />}
          </Field>
          <Field label="Auto-reply at most every (days)">
            {(a) => <Input {...a} type="number" {...g.bind('autoReplyEveryDays')} />}
          </Field>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function ReviewDialog({ item, onClose }) {
  const qc = useQueryClient();
  const [note, setNote] = useState('');
  const act = useMutation({
    mutationFn: (action) => api.post(`/admin/email/domains/${item.id}/review`, { action, note }),
    onSuccess: (_, action) => {
      toast.success(action === 'clear' ? 'Sending resumed' : 'Domain suspended');
      qc.invalidateQueries({ queryKey: ['admin-email'] });
      onClose();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={`Review ${item.domain}`}
      description={item.reason}
      footer={
        <>
          <Button
            variant="destructive"
            loading={act.isPending && act.variables === 'suspend'}
            onClick={() => act.mutate('suspend')}
          >
            Suspend
          </Button>
          <Button
            loading={act.isPending && act.variables === 'clear'}
            onClick={() => act.mutate('clear')}
          >
            Resume sending
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted-foreground">
        {item.workspace}: {item.sent7d} sent in 7 days, {item.bounced7d} bounced,{' '}
        {item.complained7d} spam complaints.
      </p>
      <Field label="Note to the business" optional>
        {(a) => <Textarea {...a} rows={3} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
    </Dialog>
  );
}

export default function AdminBusinessEmail() {
  const [review, setReview] = useState(null);
  const s = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.get('/admin/settings') });
  const q = useQuery({ queryKey: ['admin-email'], queryFn: () => api.get('/admin/email') });
  if (q.isError || s.isError)
    return <ErrorState error={q.error ?? s.error} onRetry={() => (q.refetch(), s.refetch())} />;
  if (!q.data || !s.data) return <Skeleton className="h-96" />;
  const d = q.data;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Business Email"
        description="Providers, sending limits, the abuse review queue and the mailbox reseller waitlist."
      />
      {d.sendingProvider === 'mock' && (
        <Alert variant="info" title="Demo Mode">
          Business email uses the mock provider: domains verify with simulated records and nothing
          is really sent.
        </Alert>
      )}
      {d.inboundProvider !== 'mock' && (
        <InboundLogCard log={d.inboundLog ?? []} url={d.inboundUrl} provider={d.inboundProvider} />
      )}
      <div className="grid gap-3 sm:grid-cols-4">
        {['active', 'verifying', 'setup', 'paused'].map((k) => (
          <Card key={k} className="p-4">
            <p className="text-sm capitalize text-muted-foreground">{k}</p>
            <p className="text-2xl font-semibold">{d.domains[k] ?? 0}</p>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Review queue</CardTitle>
          <CardDescription>
            Domains paused by abuse protection. Businesses can still receive mail while paused.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!d.queue.length ? (
            <EmptyState title="Nothing to review" description="Paused domains appear here." />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>Domain</TH>
                  <TH>Reason</TH>
                  <TH>7 days</TH>
                  <TH>Status</TH>
                  <TH />
                </TR>
              </THead>
              <TBody>
                {d.queue.map((x) => (
                  <TR key={x.id}>
                    <TD>
                      <p className="font-medium">{x.domain}</p>
                      <p className="text-xs text-muted-foreground">
                        {x.workspace} · {formatDate(x.pausedAt, { time: true })}
                      </p>
                    </TD>
                    <TD className="max-w-sm text-sm">{x.reason}</TD>
                    <TD className="text-sm tabular-nums">
                      {x.sent7d} sent · {x.bounced7d} bounced · {x.complained7d} spam
                    </TD>
                    <TD>
                      <Badge variant={x.status === 'suspended' ? 'danger' : 'warning'}>
                        {x.status}
                      </Badge>
                    </TD>
                    <TD>
                      <Button size="sm" variant="outline" onClick={() => setReview(x)}>
                        Review
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <ProvidersCard
        settings={s.data.settings.businessEmail}
        secrets={s.data.secrets}
        status={d.providers}
        brevoEventsUrl={d.brevoEventsUrl}
      />
      <LimitsCard settings={s.data.settings.businessEmail} />
      <Card>
        <CardHeader>
          <CardTitle>Mailbox reseller waitlist</CardTitle>
          <CardDescription>
            Businesses who want Google Workspace, Microsoft 365, Zoho or Titan mailboxes billed
            through you (coming soon).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!d.waitlist.length ? (
            <p className="text-sm text-muted-foreground">No one yet.</p>
          ) : (
            <ul className="divide-y divide-border text-sm">
              {d.waitlist.map((w) => (
                <li key={`${w.workspace}-${w.at}`} className="flex flex-wrap gap-2 py-2">
                  <span className="font-medium">{w.workspace}</span>
                  <span className="flex-1 text-muted-foreground">{w.note}</span>
                  <span className="text-xs text-muted-foreground">{formatDate(w.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {review && <ReviewDialog item={review} onClose={() => setReview(null)} />}
    </div>
  );
}
