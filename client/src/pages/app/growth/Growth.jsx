import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bot,
  Handshake,
  Mail,
  MessageSquare,
  Pause,
  Play,
  Repeat,
  Search,
  Send,
  Sparkles,
  Upload,
  UserPlus,
} from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import {
  Alert,
  Badge,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Stat,
} from '@/components/ui/misc';
import { Pagination, Table, TableSkeleton, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Tabs } from '@/components/ui/tabs';
import BuyerPosts from './BuyerPosts';
import Music from './Music';
import Funding from './Funding';
import EmailTemplates from './EmailTemplates';

const STATUS = {
  found: ['Checking', 'secondary'],
  qualified: ['Ready', 'default'],
  contacting: ['Contacting', 'default'],
  replied: ['Replied', 'success'],
  clicked: ['Clicked', 'success'],
  signed_up: ['Signed up', 'success'],
  converted: ['Customer', 'success'],
  unsubscribed: ['Unsubscribed', 'outline'],
  bounced: ['Bounced', 'danger'],
  finished: ['No response', 'secondary'],
  skipped: ['Skipped', 'outline'],
};

// D-165: lead temperature and how sure we are of the need.
const TEMP = {
  hot: ['Hot', 'danger'],
  warm: ['Warm', 'warning'],
  cold: ['Cold', 'secondary'],
  unqualified: ['Unqualified', 'outline'],
};
const LEVEL = {
  confirmed: 'Confirmed demand: they publicly asked for this',
  strong: 'Strong buying signals',
  potential: 'Potential opportunity: the need isn’t established yet',
  none: 'No buying signal seen yet: a relevant business only',
};
const FACTOR = {
  relevance: ['Service relevance', 25],
  need: ['Evidence of need', 25],
  intent: ['Buying intent', 20],
  access: ['Decision-maker reachable', 15],
  fit: ['Business suitability', 10],
  contact: ['Contact quality', 5],
};
const EMAIL_STATUS = {
  verified: ['Verified', 'success'],
  unverified: ['Not verified', 'secondary'],
  invalid: ['Invalid', 'danger'],
};
const STAGE = {
  discovered: 'Discovered',
  outreach_ready: 'Outreach ready',
  contacted: 'Contacted',
  responded: 'Responded',
  follow_up: 'Following up',
  meeting: 'Meeting',
  negotiating: 'Negotiating',
  converted: 'Customer',
  lost: 'Lost',
  stopped: 'Stopped',
  skipped: 'Skipped',
};

const AGENT = {
  setup: ['Not started', 'secondary'],
  running: ['Running', 'success'],
  paused: ['Paused', 'warning'],
};

const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);

const HOURS = {
  business: 'on weekdays between 08:00 and 18:00',
  daily: 'every day between 08:00 and 20:00',
  any: 'at any time',
};
const when = (d) =>
  new Date(d).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

/** The agent's loop in four steps, with live numbers and the autopilot switch. */
function HowItWorks({ base, agent, stats }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const auto = !agent.settings.approval;
  const setAuto = useMutation({
    mutationFn: (on) => api.put(base, { approval: !on }),
    onSuccess: (r, on) => {
      qc.setQueryData(['growth', workspace.id], r);
      toast.success(
        on
          ? 'Autopilot on: the agent sends and follows up by itself.'
          : 'Autopilot off: you approve each email first.',
      );
    },
    onError: errorToast,
  });
  const steps = [
    { icon: Search, title: 'Finds', text: 'Businesses that fit, every day', n: stats.found },
    { icon: Mail, title: 'Writes', text: 'A personal first email', n: stats.contacted },
    {
      icon: Repeat,
      title: 'Follows up',
      text: agent.settings.nurture
        ? 'After a click or reply, until they buy'
        : 'A few times, then stops',
      n: stats.followingUp,
    },
    { icon: Handshake, title: 'Wins', text: 'Customers, straight to your CRM', n: stats.customers },
  ];
  return (
    <Card className="mb-6">
      <CardContent className="grid gap-4 pt-6 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
        <ol className="grid grid-cols-2 gap-3 xl:grid-cols-4">
          {steps.map((st, i) => (
            <li key={st.title} className="min-w-0 rounded-lg border p-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <st.icon className="size-4 shrink-0 text-primary" />
                <span className="truncate">
                  {i + 1}. {st.title}
                </span>
                <span className="ml-auto tabular-nums">{st.n}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{st.text}</p>
            </li>
          ))}
        </ol>
        <div className="flex items-center justify-between gap-4 rounded-lg bg-muted/60 p-3 lg:w-72">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-sm font-medium">
              <Bot className="size-4 shrink-0" /> Autopilot
            </p>
            <p className="text-xs text-muted-foreground">
              {auto
                ? 'Sends, follows up and answers replies by itself while running.'
                : 'Off: every email waits for your approval.'}
            </p>
          </div>
          <Switch
            label="Autopilot"
            checked={auto}
            onChange={(v) => setAuto.mutate(v)}
            disabled={setAuto.isPending}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export default function Growth() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const base = `/w/${workspace.id}/growth`;
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab'));
  const q = useQuery({ queryKey: ['growth', workspace.id], queryFn: () => api.get(base) });
  const toggle = useMutation({
    mutationFn: (action) => api.post(`${base}/${action}`),
    onSuccess: (r, action) => {
      qc.setQueryData(['growth', workspace.id], r);
      toast.success(action === 'resume' ? 'Growth Agent is running' : 'Growth Agent paused');
    },
    onError: errorToast,
  });
  const find = useMutation({
    mutationFn: () => api.post(`${base}/discover`),
    onSuccess: () => {
      toast.success('Looking for businesses now. New prospects appear in a few minutes.');
      qc.invalidateQueries({ queryKey: ['growth'] });
    },
    onError: errorToast,
  });

  const sendNow = useMutation({
    mutationFn: () => api.post(`${base}/send-now`),
    onSuccess: (r) => {
      qc.setQueryData(['growth', workspace.id], r);
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
      const { sent = 0, pending = 0, followUps = 0 } = r.result ?? {};
      if (r.error && !sent) toast.error(r.error);
      else if (sent)
        toast.success(
          `Sending ${sent} email${sent === 1 ? '' : 's'} now${followUps ? ` (${followUps} follow-up${followUps === 1 ? '' : 's'})` : ''}.`,
        );
      else if (pending)
        toast.success(
          `${pending} email${pending === 1 ? ' is' : 's are'} waiting for your approval.`,
        );
      else if (r.result?.capped)
        toast.error('Today’s sending limit is reached. More go out tomorrow.');
      else toast('Nobody is due an email right now.');
      if (r.error && sent) toast.error(r.error);
      if (pending) setTab('approvals');
    },
    onError: errorToast,
  });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const { agent, stats, sending, queue, plan } = q.data;
  const notIncluded = plan && !plan.included;
  const due = (queue?.ready ?? 0) + (queue?.followUps ?? 0);
  const tabs = [
    { value: 'approvals', label: 'To approve', count: stats.pendingApproval },
    { value: 'prospects', label: 'Prospects', count: stats.found },
    { value: 'posts', label: 'Buyer posts' },
    ...(q.data.artist ? [{ value: 'music', label: 'Music' }] : []),
    ...(q.data.ngo ? [{ value: 'funding', label: 'Funding' }] : []),
    { value: 'templates', label: 'Your emails' },
    { value: 'setup', label: 'Setup' },
  ];
  const current = tabs.some((t) => t.value === tab)
    ? tab
    : agent.status === 'setup'
      ? 'setup'
      : stats.pendingApproval
        ? 'approvals'
        : 'prospects';
  const [label, variant] = AGENT[agent.status];

  return (
    <div>
      <PageHeader
        title="Growth Agent"
        description="Finds people and businesses that need what you sell, writes to them personally, follows up, and hands you the ones who respond."
        actions={
          <>
            <Badge variant={variant} className="self-center">
              {label}
            </Badge>
            <Link
              to={wsPath(workspace, 'campaigns/bulk-sms?from=growth')}
              className={buttonVariants({ variant: 'outline' })}
            >
              <MessageSquare className="size-4" /> Text by SMS
            </Link>
            {agent.status === 'running' ? (
              <>
                <Button onClick={() => sendNow.mutate()} loading={sendNow.isPending}>
                  <Send className="size-4" /> Send now{due ? ` (${due})` : ''}
                </Button>
                <Button variant="outline" onClick={() => find.mutate()} loading={find.isPending}>
                  <Search className="size-4" /> Find prospects now
                </Button>
                <Button
                  variant="outline"
                  onClick={() => toggle.mutate('pause')}
                  loading={toggle.isPending}
                >
                  <Pause className="size-4" /> Pause
                </Button>
              </>
            ) : (
              <Button
                onClick={() => toggle.mutate('resume')}
                loading={toggle.isPending}
                disabled={agent.adminPaused || agent.missing.length > 0 || notIncluded}
              >
                <Play className="size-4" /> {agent.status === 'setup' ? 'Start' : 'Resume'}
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 space-y-3">
        {notIncluded ? (
          <Alert
            variant="warning"
            title={`Your ${plan.plan} plan doesn't include the Growth Agent`}
            action={
              <Link
                to={`/app/w/${workspace.id}/billing/plans`}
                className={buttonVariants({ size: 'sm' })}
              >
                See plans
              </Link>
            }
          >
            Every paid plan, monthly or yearly, comes with it. Upgrade and the agent starts finding
            businesses for you.
          </Alert>
        ) : (
          plan && (
            <p className="text-sm text-muted-foreground" data-testid="growth-plan">
              Your {plan.plan} plan:{' '}
              {plan.prospects == null
                ? `unlimited new prospects a month (${plan.prospectsUsed} found this month)`
                : `${plan.prospectsUsed.toLocaleString()} of ${plan.prospects.toLocaleString()} new prospects found this month`}
              {plan.dailyEmails != null &&
                ` · up to ${plan.dailyEmails.toLocaleString()} agent emails a day`}
              .
            </p>
          )
        )}
        {q.data.templates?.needsReview && current !== 'templates' && (
          <Alert
            variant="warning"
            title="Your email template is waiting for review"
            action={
              <Button size="sm" variant="outline" onClick={() => setTab('templates')}>
                Review
              </Button>
            }
          >
            New first emails are on hold until you preview and approve your changes.
          </Alert>
        )}
        {agent.platformPaused && (
          <Alert variant="warning" title="Paused for everyone">
            The platform team has paused all Growth Agents for now. Yours picks up again
            automatically.
          </Alert>
        )}
        {agent.adminPaused && (
          <Alert variant="danger" title="Paused by the platform team">
            Contact support to turn your Growth Agent back on.
          </Alert>
        )}
        {agent.status !== 'running' && agent.missing.length > 0 && (
          <Alert title="Before you start">
            <ul className="list-disc pl-5">
              {agent.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </Alert>
        )}
        {agent.status === 'paused' && agent.pauseReason && !agent.adminPaused && (
          <Alert variant="warning" title="Paused">
            {agent.pauseReason}
          </Alert>
        )}
        {agent.searchNotice && !agent.lastError && (
          <Alert title="Searched to the end">{agent.searchNotice}</Alert>
        )}
        {agent.lastError && (
          <Alert
            variant="warning"
            title={
              /^Couldn/.test(agent.lastError)
                ? 'Some places couldn’t be searched (sending isn’t affected)'
                : 'Something needs attention'
            }
          >
            {agent.lastError}
          </Alert>
        )}
        {agent.status === 'running' && sending?.open && queue && due > 0 && (
          <Alert title={`${due} ${due === 1 ? 'business is' : 'businesses are'} ready to email`}>
            {queue.left > 0
              ? `The agent sends by itself every 10 minutes, up to ${queue.dailyCap} emails a day (${queue.sentToday} sent today). `
              : plan?.dailyEmails != null && queue.dailyCap >= plan.dailyEmails
                ? `Your plan's limit of ${queue.dailyCap} emails a day is reached, so the rest go out tomorrow. A bigger plan sends more. `
                : `Today's limit of ${queue.dailyCap} emails is reached, so the rest go out tomorrow. Raise "Emails per day" in Setup to send more. `}
            {agent.settings.approval
              ? 'Autopilot is off: each email waits in “To approve” until you send it.'
              : 'Press Send now to send right away.'}
          </Alert>
        )}
        {agent.status === 'running' && sending && !sending.open && (
          <Alert
            title="First emails go out during sending hours"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => sendNow.mutate()}
                loading={sendNow.isPending}
              >
                <Send className="size-4" /> Send now
              </Button>
            }
          >
            New businesses get their first email {HOURS[agent.settings.sendHours] ?? HOURS.business}{' '}
            ({sending.timezone}). Follow-ups to people who clicked or replied go out every day,
            within minutes of a click.
            {sending.nextAt && ` Next: ${when(sending.nextAt)}.`} Change this in Setup, or press
            Send now to write to everyone who is due right away.
          </Alert>
        )}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Contacted" value={stats.contacted} hint={`${stats.found} found`} />
        <Stat
          label="Responded"
          value={stats.responded}
          hint={`${stats.responseRate}% response rate`}
        />
        <Stat
          label="Being followed up"
          value={stats.followingUp}
          hint={stats.signedUp ? `${stats.signedUp} signed up` : 'until they buy'}
        />
        <Stat label="Customers won" value={stats.customers} />
        <Stat
          label="Emails this week"
          value={stats.emailsThisWeek}
          hint={`${stats.emailsSent} in total`}
        />
      </div>

      {stats.leads && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat
            label="Hot leads"
            value={stats.leads.hot}
            hint={`${stats.leads.warm} warm · ${stats.leads.cold} cold`}
          />
          <Stat
            label="Decision-makers found"
            value={stats.leads.decisionMakers}
            hint="named on their own websites"
          />
          <Stat
            label="Emails checked"
            value={stats.leads.verifiedEmails + stats.leads.unverifiedEmails}
            hint={`${stats.leads.verifiedEmails} verified · ${stats.leads.invalidEmails} invalid`}
          />
          <Stat
            label="Meetings"
            value={stats.outcomes.meetings}
            hint={`${stats.outcomes.replies} replies · ${stats.outcomes.declined ?? 0} said no · ${stats.outcomes.lost} lost`}
          />
          <Stat
            label="Conversion rate"
            value={`${stats.outcomes.conversionRate}%`}
            hint={`${stats.outcomes.bounceRate}% bounced`}
          />
        </div>
      )}

      {agent.status !== 'setup' && <HowItWorks base={base} agent={agent} stats={stats} />}

      <Tabs className="mb-4" value={current} onChange={setTab} tabs={tabs} />
      {current === 'approvals' && <Approvals base={base} />}
      {current === 'prospects' && <Prospects base={base} onPosts={() => setTab('posts')} />}
      {current === 'posts' && <BuyerPosts base={base} searchReady={q.data.searchReady} />}
      {current === 'music' && <Music base={base} />}
      {current === 'funding' && <Funding base={base} />}
      {current === 'setup' && <Setup base={base} data={q.data} />}
      {current === 'templates' && <EmailTemplates base={base} steps={agent.settings?.steps ?? 4} />}
    </div>
  );
}

function Approvals({ base }) {
  const { workspace } = useWorkspace();
  const q = useQuery({
    queryKey: ['growth', workspace.id, 'messages'],
    queryFn: () => api.get(`${base}/messages`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-64 rounded-xl" />;
  if (!q.data.messages.length)
    return (
      <EmptyState
        icon={Send}
        title="Nothing to approve"
        description="New emails appear here for you to check before they go out. Turn off approval in Setup to let the agent send on its own."
      />
    );
  return (
    <div className="space-y-4">
      {q.data.messages.map((m) => (
        <Draft key={m.id} base={base} m={m} />
      ))}
    </div>
  );
}

function Draft({ base, m }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [subject, setSubject] = useState(m.subject);
  const [body, setBody] = useState(m.body);
  const [showPreview, setShowPreview] = useState(false);
  const done = (msg) => {
    toast.success(msg);
    qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
  };
  const send = useMutation({
    mutationFn: () => api.post(`${base}/messages/${m.id}/approve`, { subject, body }),
    onSuccess: () => done(`Sent to ${m.prospect.name}`),
    onError: errorToast,
  });
  const discard = useMutation({
    mutationFn: () => api.post(`${base}/messages/${m.id}/discard`),
    onSuccess: () => done(`We won’t write to ${m.prospect.name}`),
    onError: errorToast,
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 truncate">{m.prospect.name}</span>
          <Badge variant="secondary">
            {m.kind === 'nurture'
              ? `Follow-up ${m.step}`
              : m.kind === 'reply'
                ? 'Answer to their reply'
                : `Email ${m.step}`}
          </Badge>
          {m.aiWritten && <Badge variant="outline">AI written</Badge>}
        </CardTitle>
        <CardDescription className="break-all">
          {m.prospect.email}
          {m.prospect.website && (
            <>
              {' · '}
              <a href={m.prospect.website} target="_blank" rel="noreferrer" className="underline">
                {m.prospect.website.replace(/^https?:\/\//, '')}
              </a>
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Subject">
          {(p) => <Input {...p} value={subject} onChange={(e) => setSubject(e.target.value)} />}
        </Field>
        <Field
          label="Message"
          hint="{{link}} becomes your tracked link. Your signature and an unsubscribe link are added below."
        >
          {(p) => (
            <Textarea {...p} rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
          )}
        </Field>
        {showPreview && (
          <div className="min-w-0 whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-sm">
            {m.button
              ? m.preview.split(m.button.url).map((part, i) => (
                  <span key={i}>
                    {i > 0 && (
                      <span className="my-2 inline-block rounded-lg bg-foreground px-4 py-2 font-semibold text-background">
                        {m.button.label}
                      </span>
                    )}
                    {part}
                  </span>
                ))
              : m.preview}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => send.mutate()} loading={send.isPending}>
            <Send className="size-4" /> Send
          </Button>
          <Button variant="outline" onClick={() => setShowPreview(!showPreview)}>
            {showPreview ? 'Hide preview' : 'Preview as sent'}
          </Button>
          <Button variant="ghost" onClick={() => discard.mutate()} loading={discard.isPending}>
            Don’t contact
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * Add the user's own contacts: typed, pasted or imported from a CSV file (Excel / Google Sheets). Emails go
 * to the agent's list; every row, phone-only ones too, lands in Contacts with its phone (D-151).
 */
function AddContacts({ base, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const fileRef = useRef(null);
  const add = useMutation({
    mutationFn: () => api.post(`${base}/prospects`, { text }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
      qc.invalidateQueries({ queryKey: ['contacts', workspace.id] });
      const extra = [
        r.phoneOnly
          ? `${r.phoneOnly} with only a phone number saved to Contacts for you to call`
          : '',
        r.duplicates ? `${r.duplicates} already on your list` : '',
        r.invalid.length ? `${r.invalid.length} without an email or phone number` : '',
        r.overLimit ? `${r.overLimit} over this month’s limit` : '',
      ].filter(Boolean);
      toast.success(
        `Added ${r.added} contact${r.added === 1 ? '' : 's'} for the agent to write to${extra.length ? ` (${extra.join(', ')})` : ''}.`,
        { duration: 9000 },
      );
      onClose();
    },
  });
  const readFile = (f) => {
    if (!f) return;
    if (f.size > 450_000) {
      toast.error('That file is too big. Split it into files of up to 1,000 rows.');
      return;
    }
    if (/\.(xlsx?|numbers)$/i.test(f.name)) {
      toast.error('Save the sheet as CSV first (File → Download → CSV, or Save As → CSV).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setText(String(reader.result ?? ''));
      setFileName(f.name);
    };
    reader.readAsText(f);
  };
  const rows = text.split(/\n/).filter((l) => l.trim());
  const isFile = /e-?mail|phone|mobile/i.test(rows[0] ?? '') && /[,;\t]/.test(rows[0] ?? '');
  const n = (isFile ? rows.slice(1) : rows).filter(
    (l) => l.includes('@') || (l.replace(/\D/g, '').length >= 8 && /\d{3}/.test(l)),
  ).length;
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add your own contacts"
      description="People or businesses you know or have met. The agent writes to the ones with an email, follows up, and stops when they reply or unsubscribe. Everyone is also saved to Contacts with their phone number."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => add.mutate()} loading={add.isPending} disabled={!n}>
            Add {n || ''} contact{n === 1 ? '' : 's'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-border p-3 text-sm">
          <Upload className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 text-muted-foreground">
            {fileName ? (
              <>
                <b className="text-foreground">{fileName}</b>: {Math.max(0, rows.length - 1)} rows
                read.
              </>
            ) : (
              'Have a list? Import a CSV from Excel or Google Sheets with columns like Name, Email, Phone, Website.'
            )}
          </p>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain"
            className="sr-only"
            aria-label="Import a CSV file"
            onChange={(e) => readFile(e.target.files?.[0])}
          />
          <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
            {fileName ? 'Choose another file' : 'Import file'}
          </Button>
        </div>
        <Field
          label="Contacts"
          error={
            add.error?.fields?.text ??
            (add.error && !add.error.fields?.text ? add.error.message : null)
          }
          hint="One per line: an email, a phone number or both, with a name or website if you like, e.g. “Ada, ada@shop.com, 0803 555 0100”. Only add people who’d expect to hear from you."
        >
          {(p) => (
            <Textarea
              {...p}
              rows={8}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setFileName('');
              }}
              placeholder={
                'Ada, ada@lekkibakes.com, 0803 555 0100\nhello@primehomes.ng\nTunde <tunde@example.com>, +234 812 345 6789\nBisi, 0809 111 2222'
              }
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function Prospects({ base, onPosts }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [temperature, setTemperature] = useState('');
  const [party, setParty] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(null);
  const params = new URLSearchParams({ page: String(page) });
  if (status) params.set('status', status);
  if (temperature) params.set('temperature', temperature);
  if (party) params.set('party', party);
  if (search.trim()) params.set('q', search.trim());
  const q = useQuery({
    queryKey: ['growth', workspace.id, 'prospects', status, temperature, party, search, page],
    queryFn: () => api.get(`${base}/prospects?${params}`),
    placeholderData: (prev) => prev,
  });
  const act = useMutation({
    mutationFn: ({ id, action }) => api.patch(`${base}/prospects/${id}`, { action }),
    onSuccess: (r, { action }) => {
      toast.success(
        {
          exclude: 'Removed from the list',
          converted: 'Marked as a customer',
          stop: 'Follow-ups stopped',
          resume: 'Follow-ups resumed',
          meeting: 'Marked: meeting or enquiry',
          negotiating: 'Marked: negotiating',
          lost: 'Marked as lost; follow-ups stopped',
          reopen: 'Deal reopened',
        }[action],
      );
      if (r?.prospect && open?.id === r.prospect.id) setOpen(r.prospect);
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
    },
    onError: errorToast,
  });
  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Individuals or businesses">
          {[
            ['', 'Everyone', null],
            ['individual', 'Individuals', q.data?.parties?.individual],
            ['business', 'Businesses', q.data?.parties?.business],
          ].map(([k, label, n]) => (
            <Button
              key={k || 'all'}
              size="sm"
              variant={party === k ? 'default' : 'outline'}
              aria-pressed={party === k}
              onClick={() => {
                setParty(k);
                setPage(1);
              }}
            >
              {label}
              {n != null && <span className="tabular-nums opacity-75">{n}</span>}
            </Button>
          ))}
        </div>
        {party === 'individual' && q.data && (
          <Alert title="Where individuals come from">
            People asking for what you sell in public posts, and self-employed people (tutors,
            photographers, tailors, artisans) who publish an email. Most people don’t put an email
            in their posts, so they wait on the Buyer posts tab for you to reply there.
            {q.data.postsWaiting > 0 && (
              <Button size="sm" variant="outline" className="mt-2 block" onClick={onPosts}>
                {q.data.postsWaiting} {q.data.postsWaiting === 1 ? 'person is' : 'people are'}{' '}
                waiting on Buyer posts
              </Button>
            )}
            {!q.data.searchReady && (
              <span className="mt-2 block">
                Searching public posts isn’t switched on yet, so only self-employed listings are
                found.
              </span>
            )}
          </Alert>
        )}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            aria-label="Search prospects"
            placeholder="Search by name, email or contact person"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <Select
            aria-label="Status"
            className="sm:w-56"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All</option>
            <option value="responded">Responded</option>
            {Object.entries(STATUS).map(([k, [l]]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Lead temperature"
            className="sm:w-40"
            value={temperature}
            onChange={(e) => {
              setTemperature(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Any lead</option>
            {Object.entries(TEMP).map(([k, [l]]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
          <Button variant="outline" className="shrink-0" onClick={() => setAdding(true)}>
            <UserPlus className="size-4" /> Add contacts
          </Button>
        </div>
        {adding && <AddContacts base={base} onClose={() => setAdding(false)} />}
        {open && (
          <ProspectDetail
            p={open}
            busy={act.isPending}
            onAction={(action) => act.mutate({ id: open.id, action })}
            onClose={() => setOpen(null)}
          />
        )}
        {q.error ? (
          <ErrorState error={q.error} onRetry={q.refetch} />
        ) : !q.data ? (
          <TableSkeleton cols={5} />
        ) : !q.data.prospects.length ? (
          <EmptyState
            icon={Search}
            title="No prospects yet"
            description="Once the agent is running, the people and businesses it finds show up here. You can also add people you know with “Add contacts”."
            action={
              <Button variant="outline" onClick={() => setAdding(true)}>
                <UserPlus className="size-4" /> Add contacts
              </Button>
            }
          />
        ) : (
          <>
            <Table>
              <THead>
                <TR>
                  <TH>Prospect</TH>
                  <TH>Lead</TH>
                  <TH>Status</TH>
                  <TH>Emails</TH>
                  <TH className="text-right">Actions</TH>
                </TR>
              </THead>
              <TBody>
                {q.data.prospects.map((p) => {
                  const [l, v] = STATUS[p.status];
                  return (
                    <TR key={p.id}>
                      <TD className="min-w-0 max-w-xs">
                        <p className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate font-medium">{p.name}</span>
                          <Badge variant="outline" className="shrink-0">
                            {p.party === 'individual' ? 'Individual' : 'Business'}
                          </Badge>
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {[p.categoryLabel, p.city, p.email, p.phone].filter(Boolean).join(' · ')}
                        </p>
                        {p.decisionMaker && (
                          <p className="truncate text-xs">
                            {p.decisionMaker.name}
                            {p.decisionMaker.title ? `, ${p.decisionMaker.title}` : ''}
                          </p>
                        )}
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 sm:hidden">
                          <Badge variant={v}>{l}</Badge>
                          {p.temperature && (
                            <Badge variant={TEMP[p.temperature]?.[1] ?? 'outline'}>
                              {TEMP[p.temperature]?.[0]}
                            </Badge>
                          )}
                          <button
                            type="button"
                            className="text-xs font-medium text-primary underline-offset-2 hover:underline"
                            onClick={() => setOpen(p)}
                          >
                            Why?
                          </button>
                        </div>
                      </TD>
                      <TD className="min-w-0 max-w-[14rem]">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {p.temperature && (
                            <Badge variant={TEMP[p.temperature]?.[1] ?? 'outline'}>
                              {TEMP[p.temperature]?.[0] ?? p.temperature}
                            </Badge>
                          )}
                          <span className="text-sm tabular-nums">{p.fitScore ?? '—'}</span>
                        </div>
                        {p.fitReason && (
                          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                            {p.fitReason}
                          </p>
                        )}
                        <button
                          type="button"
                          className="mt-1 text-xs font-medium text-primary underline-offset-2 hover:underline"
                          onClick={() => setOpen(p)}
                        >
                          Why this lead?
                        </button>
                      </TD>
                      <TD>
                        <Badge variant={v} title={p.skipReason ?? undefined}>
                          {l}
                        </Badge>
                        {p.skipReason && (
                          <p className="mt-1 text-xs text-muted-foreground">{p.skipReason}</p>
                        )}
                        {p.signals?.redirect && (
                          <p className="mt-1 text-xs break-all text-muted-foreground">
                            {p.signals.redirect.why === 'bounce'
                              ? `${p.signals.redirect.from} bounced: now writing to ${p.email}`
                              : `Their auto-reply pointed to ${p.email}: writing there instead`}
                          </p>
                        )}
                        {p.nurtureNextAt && (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Next follow-up {when(p.nurtureNextAt)}
                          </p>
                        )}
                      </TD>
                      <TD>{p.step + (p.nurtureStep ?? 0)}</TD>
                      <TD className="text-right">
                        <div className="flex justify-end gap-1">
                          {p.threadId && (
                            <Link
                              className={buttonVariants({ size: 'sm', variant: 'ghost' })}
                              to={`/app/w/${workspace.id}/email/t/${p.threadId}`}
                            >
                              Thread
                            </Link>
                          )}
                          {['qualified', 'contacting', 'found'].includes(p.status) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => act.mutate({ id: p.id, action: 'exclude' })}
                            >
                              Exclude
                            </Button>
                          )}
                          {['replied', 'clicked', 'signed_up'].includes(p.status) && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  act.mutate({
                                    id: p.id,
                                    action: p.nurtureNextAt ? 'stop' : 'resume',
                                  })
                                }
                              >
                                {p.nurtureNextAt ? 'Stop follow-ups' : 'Resume follow-ups'}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => act.mutate({ id: p.id, action: 'converted' })}
                              >
                                Mark customer
                              </Button>
                            </>
                          )}
                        </div>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
            <Pagination page={page} per={50} total={q.data.total} onPage={setPage} />
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Why the agent picked this prospect, who decides there, and the deal stage (D-165). */
function ProspectDetail({ p, onClose, onAction, busy }) {
  const responded = ['replied', 'clicked', 'signed_up', 'contacting'].includes(p.status);
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={p.name}
      description={[p.categoryLabel, p.city, STAGE[p.stage]].filter(Boolean).join(' · ')}
      footer={
        <Button variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-5 text-sm">
        <section>
          <div className="flex flex-wrap items-center gap-2">
            {p.temperature && (
              <Badge variant={TEMP[p.temperature]?.[1] ?? 'outline'}>
                {TEMP[p.temperature]?.[0]} lead
              </Badge>
            )}
            <span className="tabular-nums text-muted-foreground">
              Score {p.fitScore ?? '—'}/100
            </span>
          </div>
          <p className="mt-2 font-medium">{LEVEL[p.evidenceLevel ?? 'none']}</p>
          {p.need && <p className="mt-1 text-muted-foreground">{p.need}</p>}
        </section>

        <section>
          <h3 className="mb-2 font-medium">What we saw</h3>
          {p.evidence?.length ? (
            <ul className="space-y-2">
              {p.evidence.map((e) => (
                <li key={e.key} className="rounded-md border p-2">
                  <p className="font-medium">{e.label}</p>
                  <p className="text-xs break-words text-muted-foreground">{e.evidence}</p>
                  {e.url && (
                    <a
                      className="text-xs break-all text-primary underline"
                      href={e.url}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      {e.url}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">
              Nothing specific on their public pages. The agent treats this as a relevant business,
              not a confirmed need.
            </p>
          )}
        </section>

        <section>
          <h3 className="mb-2 font-medium">Who to talk to</h3>
          {p.decisionMaker ? (
            <p>
              {p.decisionMaker.name}
              {p.decisionMaker.title ? `, ${p.decisionMaker.title}` : ''}
              <span className="block text-xs text-muted-foreground">
                {p.decisionMaker.email
                  ? `Their own address, published on the website: ${p.decisionMaker.email}`
                  : 'No personal email published, so the agent writes to the business address.'}
              </span>
            </p>
          ) : (
            <p className="text-muted-foreground">
              No decision-maker named on their website. The agent writes to the business address.
            </p>
          )}
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {p.email && (
              <>
                <dt className="text-muted-foreground">Email</dt>
                <dd className="flex min-w-0 flex-wrap items-center gap-1.5 break-all">
                  {p.email}
                  {p.emailStatus && (
                    <Badge variant={EMAIL_STATUS[p.emailStatus]?.[1] ?? 'outline'}>
                      {EMAIL_STATUS[p.emailStatus]?.[0] ?? p.emailStatus}
                    </Badge>
                  )}
                </dd>
              </>
            )}
            {(p.phoneE164 || p.phone) && (
              <>
                <dt className="text-muted-foreground">Phone</dt>
                <dd>{p.phoneE164 ?? p.phone}</dd>
              </>
            )}
            {p.website && (
              <>
                <dt className="text-muted-foreground">Website</dt>
                <dd className="break-all">{p.website}</dd>
              </>
            )}
            {p.socials?.linkedin && (
              <>
                <dt className="text-muted-foreground">LinkedIn</dt>
                <dd className="break-all">{p.socials.linkedin}</dd>
              </>
            )}
            {p.sourceUrl && p.sourceUrl !== p.website && (
              <>
                <dt className="text-muted-foreground">Found at</dt>
                <dd className="break-all">{p.sourceUrl}</dd>
              </>
            )}
            <dt className="text-muted-foreground">Found</dt>
            <dd>
              {when(p.createdAt)} ({p.source}){p.checkedAt ? `, checked ${when(p.checkedAt)}` : ''}
            </dd>
          </dl>
        </section>

        {p.scoreBreakdown && (
          <section>
            <h3 className="mb-2 font-medium">Score</h3>
            <ul className="grid gap-1 text-xs sm:grid-cols-2">
              {Object.entries(FACTOR).map(([k, [label]]) => (
                <li key={k} className="flex justify-between gap-2 rounded border px-2 py-1">
                  <span className="min-w-0 truncate">{label}</span>
                  <span className="shrink-0 tabular-nums">{p.scoreBreakdown[k] ?? 0}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {(responded || p.dealStage) && p.status !== 'converted' && (
          <section>
            <h3 className="mb-2 font-medium">Deal</h3>
            <div className="flex flex-wrap gap-2">
              {p.dealStage !== 'meeting' && p.dealStage !== 'lost' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAction('meeting')}
                >
                  Meeting or enquiry
                </Button>
              )}
              {p.dealStage !== 'negotiating' && p.dealStage !== 'lost' && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAction('negotiating')}
                >
                  Negotiating
                </Button>
              )}
              {p.dealStage !== 'lost' ? (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAction('lost')}>
                  Lost
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAction('reopen')}
                >
                  Reopen
                </Button>
              )}
              <Button size="sm" disabled={busy} onClick={() => onAction('converted')}>
                Mark customer
              </Button>
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}

function Setup({ base, data }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const cats = useQuery({
    queryKey: ['growth-categories'],
    queryFn: () => api.get(`${base}/categories`),
    staleTime: Infinity,
  });
  const [s, setS] = useState(null);
  const [places, setPlaces] = useState('');
  const [errors, setErrors] = useState({});
  const [describe, setDescribe] = useState('');
  useEffect(() => {
    setS(data.agent.settings);
    setPlaces(data.agent.settings.places.join('\n'));
  }, [data.agent.settings]);
  const save = useMutation({
    mutationFn: () =>
      api.put(base, {
        offer: s.offer,
        link: s.link,
        idealCustomer: s.idealCustomer,
        categories: s.categories,
        places: places
          .split(/\n|;/)
          .map((x) => x.trim())
          .filter(Boolean),
        autoPlaces: s.autoPlaces !== false,
        senderName: s.senderName,
        signature: s.signature,
        reason: s.reason,
        buttonText: s.buttonText,
        approval: s.approval,
        dailyCap: s.dailyCap,
        steps: s.steps,
        addressId: s.addressId,
        sendHours: s.sendHours,
        nurture: s.nurture,
        nurtureSteps: s.nurtureSteps,
        monthly: s.monthly,
        aiReplies: s.aiReplies,
        pricing: s.pricing,
        incentive: s.incentive,
        addToContacts: s.addToContacts,
        service: s.service,
        roles: (s.roles ?? []).map((x) => x.trim()).filter((x) => x.length >= 2),
        quality: s.quality,
        prospectTarget: s.prospectTarget || null,
        followUpDays: (s.followUpDays ?? []).filter((n) => Number(n) > 0).map(Number),
        intentSearch: s.intentSearch,
        buyerPosts: s.buyerPosts,
        platforms: s.platforms ?? [],
        audience: s.audience ?? 'both',
      }),
    onSuccess: (r) => {
      setErrors({});
      qc.setQueryData(['growth', workspace.id], r);
      toast.success('Growth Agent settings saved');
    },
    onError: (e) => {
      setErrors(e.fields ?? {});
      errorToast(e);
    },
  });
  const suggest = useMutation({
    mutationFn: () =>
      api.post(`${base}/suggest`, { offer: s.offer, idealCustomer: s.idealCustomer }),
    onSuccess: ({ suggestion: x }) => {
      setS((cur) => ({
        ...cur,
        offer: x.offer,
        idealCustomer: x.idealCustomer || cur.idealCustomer,
        // Keep the owner's own picks; only fill categories when none are chosen yet.
        categories: cur.categories.length ? cur.categories : x.categories,
      }));
      toast.success(
        x.aiWritten
          ? 'Suggestion added. Edit it as you like, then Save.'
          : 'A starting point is filled in. Edit it to match your business, then Save.',
      );
    },
    onError: errorToast,
  });
  const plan = useMutation({
    mutationFn: () => api.post(`${base}/plan`, { text: describe }),
    onSuccess: ({ plan: x }) => {
      setS((cur) => ({
        ...cur,
        categories: x.categories.length ? x.categories : cur.categories,
        idealCustomer: x.idealCustomer || cur.idealCustomer,
        service: x.service || cur.service,
        roles: x.roles.length ? x.roles : cur.roles,
        quality: x.quality ?? cur.quality,
        prospectTarget: x.prospectTarget ?? cur.prospectTarget,
      }));
      if (x.places.length) setPlaces(x.places.join('\n'));
      toast.success('Settings filled in from your description. Check them, then Save.');
    },
    onError: errorToast,
  });
  const placeLines = () =>
    places
      .split(/\n|;/)
      .map((x) => x.trim())
      .filter(Boolean);
  const [area, setArea] = useState('');
  const [found, setFound] = useState(null);
  const suggestPlaces = useMutation({
    mutationFn: () =>
      api.post(`${base}/places/suggest`, {
        area,
        count: 15,
        existing: placeLines(),
        service: s.service ?? '',
        categories: s.categories,
      }),
    onSuccess: (r) => {
      setFound({ ...r, picked: r.places });
      if (!r.places.length && !r.fixes.length) toast.info('No new places to add for that area');
    },
    onError: errorToast,
  });
  const addFound = () => {
    const now = placeLines();
    const fixed = now.map(
      (p) => found.fixes.find((f) => f.from === p && f.apply !== false)?.to ?? p,
    );
    const merged = [...new Set([...fixed, ...found.picked])].slice(0, 100);
    setPlaces(merged.join('\n'));
    setFound(null);
    toast.success('Places added. Press Save to keep them.');
  };
  const rebuild = useMutation({
    mutationFn: () => api.post(`${base}/icp`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['growth', workspace.id] });
      toast.success('The agent re-read your business');
    },
    onError: errorToast,
  });
  if (!s) return null;
  const set = (p) => setS({ ...s, ...p });
  const icp = data.agent.icp;
  const toggleCat = (k) =>
    set({
      categories: s.categories.includes(k)
        ? s.categories.filter((c) => c !== k)
        : [...s.categories, k],
    });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card className="min-w-0 lg:col-span-2">
        <CardHeader>
          <CardTitle>Describe who you want</CardTitle>
          <CardDescription>
            Say it in your own words. The agent fills in the settings below for you to check.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Textarea
            aria-label="Describe who you want"
            rows={3}
            value={describe}
            placeholder="E.g. Find private secondary schools in Accra, Ghana that may need school management software. Prioritise schools without student portals and find their proprietors or ICT managers."
            onChange={(e) => setDescribe(e.target.value)}
          />
          <Button
            variant="outline"
            onClick={() => plan.mutate()}
            loading={plan.isPending}
            disabled={describe.trim().length < 10}
          >
            <Sparkles className="size-4" /> Fill in settings
          </Button>
        </CardContent>
      </Card>

      {icp && (
        <Card className="min-w-0 lg:col-span-2">
          <CardHeader>
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
              <div className="min-w-0 flex-1">
                <CardTitle>What the agent understood</CardTitle>
                <CardDescription>
                  Built from what you offer, your products, services and knowledge base. It decides
                  which signs of need to look for and who to write to.
                </CardDescription>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => rebuild.mutate()}
                loading={rebuild.isPending}
              >
                <Repeat className="size-4" /> Read my business again
              </Button>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
            {[
              ['You sell', icp.services],
              ['Problems you solve', icp.problems],
              ['Who decides', icp.roles],
              ['Search phrases for buyers with intent', icp.phrases],
            ].map(([label, list]) => (
              <div key={label} className="min-w-0">
                <p className="mb-1 font-medium">{label}</p>
                {list?.length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((x) => (
                      <Badge key={x} variant="secondary" className="max-w-full truncate">
                        {x}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">Add more about what you offer.</p>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card className="min-w-0">
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
            <div className="min-w-0 flex-1">
              <CardTitle>What you sell, and to whom</CardTitle>
              <CardDescription>
                The agent uses this to pick businesses and write about their needs.
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              onClick={() => suggest.mutate()}
              loading={suggest.isPending}
            >
              <Sparkles className="size-4" />
              {s.offer?.trim() ? 'Improve with AI' : 'Write with AI'}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field
            label="What you offer"
            error={errors.offer}
            hint="One or two sentences, in plain words."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={s.offer}
                onChange={(e) => set({ offer: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Link people should visit"
            error={errors.link}
            hint="Your website, a booking page or a sign-up page."
          >
            {(p) => (
              <Input
                {...p}
                type="url"
                placeholder="https://"
                value={s.link}
                onChange={(e) => set({ link: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Your ideal customer"
            optional
            hint="E.g. “restaurants and clinics that get lots of WhatsApp enquiries”."
          >
            {(p) => (
              <Input
                {...p}
                value={s.idealCustomer}
                onChange={(e) => set({ idealCustomer: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Service to promote"
            optional
            hint="If you sell several things, the one these emails are about."
          >
            {(p) => (
              <Input
                {...p}
                value={s.service ?? ''}
                onChange={(e) => set({ service: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Decision-makers to look for"
            optional
            hint="Job titles, separated by commas, e.g. “proprietor, principal, ICT manager”."
          >
            {(p) => (
              <Input
                {...p}
                value={(s.roles ?? []).join(', ')}
                onChange={(e) =>
                  set({
                    roles: e.target.value
                      .split(',')
                      .map((x) => x.trimStart())
                      .filter((x, i, a) => x || i === a.length - 1)
                      .slice(0, 8),
                  })
                }
              />
            )}
          </Field>
          <fieldset className="min-w-0">
            <legend className="mb-2 text-sm font-medium">Kinds of businesses to find</legend>
            <div className="flex flex-wrap gap-2">
              {(cats.data?.categories ?? []).map((c) => (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={s.categories.includes(c.key)}
                  onClick={() => toggleCat(c.key)}
                  className={`rounded-full border px-3 py-1 text-sm ${s.categories.includes(c.key) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </fieldset>
          <Field
            label="Where to look"
            error={errors.places}
            hint="Up to 100, one city or area per line, with its state or country, e.g. “Ikeja, Lagos” or “Hamilton, Ontario, Canada”. List towns or areas; for a whole country or state the agent adds towns inside it. In Canada, Australia and New Zealand only addresses a business publishes itself are emailed; in the UK only companies; most EU countries are skipped."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={places}
                onChange={(e) => setPlaces(e.target.value)}
              />
            )}
          </Field>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Add nearby places by itself</p>
              <p className="text-xs text-muted-foreground">
                When your places have no new businesses left (or you listed a whole country or
                state), the agent adds the nearest towns to this list and searches them. You can
                remove any of them.
              </p>
            </div>
            <Switch
              label="Add nearby places by itself"
              checked={s.autoPlaces !== false}
              onChange={(v) => set({ autoPlaces: v })}
            />
          </div>
          <div className="min-w-0 rounded-lg border border-border p-3">
            <p className="text-sm font-medium">Suggest places</p>
            <p className="text-xs text-muted-foreground">
              Type a country, state or region (or leave it empty for your own area) and we list the
              cities worth searching. We also point out entries that look wrong.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Input
                className="min-w-0 flex-1"
                aria-label="Area to suggest places in"
                placeholder="e.g. Ontario, Canada"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    suggestPlaces.mutate();
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                className="shrink-0"
                onClick={() => suggestPlaces.mutate()}
                loading={suggestPlaces.isPending}
              >
                <Sparkles className="size-4" /> Suggest places
              </Button>
            </div>
            {found && (found.places.length > 0 || found.fixes.length > 0) && (
              <div className="mt-3 space-y-3">
                {found.fixes.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium">Looks wrong</p>
                    {found.fixes.map((f, i) => (
                      <label key={f.from} className="flex min-w-0 items-start gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={f.apply !== false}
                          onChange={(e) =>
                            setFound((cur) => ({
                              ...cur,
                              fixes: cur.fixes.map((x, j) =>
                                j === i ? { ...x, apply: e.target.checked } : x,
                              ),
                            }))
                          }
                        />
                        <span className="min-w-0">
                          Change “{f.from}” to “{f.to}”
                          {f.why && <span className="text-muted-foreground"> ({f.why})</span>}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                {found.places.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium">
                      Places in {found.area} ({found.picked.length} picked)
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {found.places.map((p) => {
                        const on = found.picked.includes(p);
                        return (
                          <button
                            key={p}
                            type="button"
                            aria-pressed={on}
                            onClick={() =>
                              setFound((cur) => ({
                                ...cur,
                                picked: on ? cur.picked.filter((x) => x !== p) : [...cur.picked, p],
                              }))
                            }
                            className={`rounded-full border px-3 py-1 text-sm ${on ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground'}`}
                          >
                            {p}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" onClick={addFound}>
                    Add to the list
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setFound(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Sending</CardTitle>
          <CardDescription>
            Emails go out from your Business Email, so replies land in your inbox.{' '}
            {!data.addresses.length && (
              <Link className="underline" to={`/app/w/${workspace.id}/email`}>
                Set up Business Email first.
              </Link>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Send from" error={errors.addressId}>
            {(p) => (
              <Select
                {...p}
                value={s.addressId ?? ''}
                onChange={(e) => set({ addressId: e.target.value || null })}
              >
                <option value="">Choose an address</option>
                {data.addresses.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.address}
                    {a.ready ? '' : ' (not ready to send yet)'}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Sign emails as" hint="E.g. “Ada from Bright Agency”.">
              {(p) => (
                <Input
                  {...p}
                  value={s.senderName}
                  onChange={(e) => set({ senderName: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Emails per day"
              hint="Up to 500. Your plan's daily email limit and your mailbox provider's limit also apply. Build up over 2–3 weeks so emails don't land in spam."
            >
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  min={1}
                  max={500}
                  value={s.dailyCap}
                  onChange={(e) => set({ dailyCap: Number(e.target.value) || 1 })}
                />
              )}
            </Field>
          </div>
          <Field
            label="Signature"
            optional
            hint="Name, company, phone and postal address (required by anti-spam laws in many countries)."
          >
            {(p) => (
              <Textarea
                {...p}
                rows={3}
                value={s.signature}
                onChange={(e) => set({ signature: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Words on the email’s button"
            optional
            hint="Your link appears as a button, e.g. “See our menu” or “Book a tasting”. Leave empty for “See what we offer”."
          >
            {(p) => (
              <Input
                {...p}
                maxLength={40}
                placeholder="See what we offer"
                value={s.buttonText ?? ''}
                onChange={(e) => set({ buttonText: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Why they’re getting the email"
            optional
            hint="Shown next to the unsubscribe link, after “You’re getting this because…”. E.g. “your business is listed on Google Maps”."
          >
            {(p) => (
              <Input
                {...p}
                placeholder="your business contact details are published online"
                value={s.reason}
                onChange={(e) => set({ reason: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="When first emails go out"
            hint="Your workspace time zone. Follow-ups to interested people go out every day either way."
          >
            {(p) => (
              <Select
                {...p}
                value={s.sendHours}
                onChange={(e) => set({ sendHours: e.target.value })}
              >
                <option value="business">Weekdays, 08:00–18:00 (best for business owners)</option>
                <option value="daily">Every day, 08:00–20:00</option>
                <option value="any">Any time</option>
              </Select>
            )}
          </Field>
          <Field
            label="First emails per business"
            hint="The first email plus up to three reminders over about two weeks, for businesses that haven't responded yet."
          >
            {(p) => (
              <Select
                {...p}
                value={s.steps}
                onChange={(e) => set({ steps: Number(e.target.value) })}
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="Who to find"
            hint="Individuals: people who post that they need what you sell, and freelancers known by their own name. Businesses: shops, offices, churches, venues and other organisations."
          >
            {(p) => (
              <Select
                {...p}
                value={s.audience ?? 'both'}
                onChange={(e) => set({ audience: e.target.value })}
              >
                <option value="both">Individuals and businesses</option>
                <option value="individuals">Individuals only</option>
                <option value="businesses">Businesses only</option>
              </Select>
            )}
          </Field>
          <Field
            label="Which leads get emails"
            hint="Hot: they asked for it or show buying intent. Warm: clear signs of need. Cold: the right kind of business, no sign yet."
          >
            {(p) => (
              <Select
                {...p}
                value={s.quality ?? 'warm'}
                onChange={(e) => set({ quality: e.target.value })}
              >
                <option value="all">Hot, warm and cold</option>
                <option value="warm">Hot and warm only</option>
                <option value="hot">Hot only</option>
              </Select>
            )}
          </Field>
          <Field
            label="Stop finding new businesses after"
            optional
            hint="Leave empty to keep finding them within your plan’s monthly limit."
          >
            {(p) => (
              <Input
                {...p}
                type="number"
                min={10}
                max={5000}
                value={s.prospectTarget ?? ''}
                onChange={(e) =>
                  set({ prospectTarget: e.target.value ? Number(e.target.value) : null })
                }
              />
            )}
          </Field>
          {s.steps > 1 && (
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm font-medium">Days between reminders</legend>
              <p className="mb-2 text-xs text-muted-foreground">
                Empty uses the default (3, 4 and 7 days). Reminders stop when they reply,
                unsubscribe or bounce.
              </p>
              <div className="grid grid-cols-3 gap-2">
                {Array.from({ length: s.steps - 1 }, (_, i) => (
                  <Input
                    key={i}
                    type="number"
                    min={1}
                    max={30}
                    aria-label={`Days before reminder ${i + 1}`}
                    placeholder={String([3, 4, 7][i])}
                    value={s.followUpDays?.[i] ?? ''}
                    onChange={(e) => {
                      const next = [...(s.followUpDays ?? [])];
                      next[i] = e.target.value ? Number(e.target.value) : undefined;
                      set({ followUpDays: next });
                    }}
                  />
                ))}
              </div>
            </fieldset>
          )}
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Also look for organisations asking for it</p>
              <p className="text-xs text-muted-foreground">
                Searches the web for tenders, job posts and requests that match what you sell (when
                web search is set up on the platform).
              </p>
            </div>
            <Switch
              label="Also look for organisations asking for it"
              checked={s.intentSearch !== false}
              onChange={(v) => set({ intentSearch: v })}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Find people posting that they need it</p>
              <p className="text-xs text-muted-foreground">
                Checks public posts on social networks, forums and the web for people asking for
                what you sell. Each one is checked by AI and listed in “Buyer posts” with a reply
                you can paste.
              </p>
            </div>
            <Switch
              label="Find people posting that they need it"
              checked={s.buyerPosts !== false}
              onChange={(v) => set({ buyerPosts: v })}
            />
          </div>
          {s.buyerPosts !== false && (data.platforms ?? []).length > 0 && (
            <fieldset className="min-w-0">
              <legend className="mb-1 text-sm font-medium">Where to look</legend>
              <p className="mb-2 text-xs text-muted-foreground">
                Leave all unticked to look everywhere.
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {data.platforms.map((pl) => (
                  <label key={pl.key} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={(s.platforms ?? []).includes(pl.key)}
                      onChange={(e) =>
                        set({
                          platforms: e.target.checked
                            ? [...(s.platforms ?? []), pl.key]
                            : (s.platforms ?? []).filter((k) => k !== pl.key),
                        })
                      }
                    />
                    {pl.label}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Autopilot</p>
              <p className="text-xs text-muted-foreground">
                On: the agent sends, follows up and answers replies by itself. Off: every email
                waits in “To approve”.
              </p>
            </div>
            <Switch
              label="Autopilot"
              checked={!s.approval}
              onChange={(v) => set({ approval: !v })}
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Add every prospect to Contacts</p>
              <p className="text-xs text-muted-foreground">
                Businesses the agent finds go straight into Contacts with their email and phone,
                tagged “Growth prospect”, so you can call them too. Businesses with only a phone
                number are saved as well.
              </p>
            </div>
            <Switch
              label="Add every prospect to Contacts"
              checked={s.addToContacts !== false}
              onChange={(v) => set({ addToContacts: v })}
            />
          </div>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </CardContent>
      </Card>

      <Card className="min-w-0 lg:col-span-2">
        <CardHeader>
          <CardTitle>After they show interest</CardTitle>
          <CardDescription>
            When someone clicks your link or replies, they become a lead and the agent keeps
            following up, each email on a new angle (how it works, results, price, common worries, a
            direct question), until they buy, unsubscribe or say no. Purchases are detected from
            paid orders, or mark them as a customer yourself.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Follow up until they buy</p>
                <p className="text-xs text-muted-foreground">
                  The first follow-up goes out minutes after a click.
                </p>
              </div>
              <Switch
                label="Follow up until they buy"
                checked={s.nurture}
                onChange={(v) => set({ nurture: v })}
              />
            </div>
            <Field
              label="Follow-up emails"
              hint="Spread over about a month (day 0, 1, 3, 5, 8, 12…)."
            >
              {(p) => (
                <Select
                  {...p}
                  disabled={!s.nurture}
                  value={s.nurtureSteps}
                  onChange={(e) => set({ nurtureSteps: Number(e.target.value) })}
                >
                  {[4, 6, 8, 10, 12].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Then check in monthly</p>
                <p className="text-xs text-muted-foreground">
                  One short note a month (up to six) if they still haven’t bought.
                </p>
              </div>
              <Switch
                label="Check in monthly"
                checked={s.monthly}
                disabled={!s.nurture}
                onChange={(v) => set({ monthly: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Answer their replies with AI</p>
                <p className="text-xs text-muted-foreground">
                  Answers questions and points them to the next step. Asks you to reply when a
                  person should (a call, a custom quote, a complaint).
                </p>
              </div>
              <Switch
                label="Answer replies with AI"
                checked={s.aiReplies}
                onChange={(v) => set({ aiReplies: v })}
              />
            </div>
          </div>
          <div className="space-y-4">
            <Field
              label="Plans and prices"
              optional
              error={errors.pricing}
              hint="What the agent may quote, e.g. “Starter ₦15,000/month, Growth ₦39,000/month, 14-day free trial”. It never invents prices."
            >
              {(p) => (
                <Textarea
                  {...p}
                  rows={3}
                  value={s.pricing}
                  onChange={(e) => set({ pricing: e.target.value })}
                />
              )}
            </Field>
            <Field
              label="Special offer"
              optional
              error={errors.incentive}
              hint="Optional, e.g. “20% off the first month with code GROW20”. Leave empty and it won’t offer discounts."
            >
              {(p) => (
                <Input
                  {...p}
                  value={s.incentive}
                  onChange={(e) => set({ incentive: e.target.value })}
                />
              )}
            </Field>
            <Button onClick={() => save.mutate()} loading={save.isPending}>
              Save
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
