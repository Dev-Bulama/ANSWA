import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Download, FlaskConical, PlugZap, RefreshCw, Send, Unplug } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { CHANNELS } from '@/pages/app/inbox/common';
import { Snippet } from './common';
import { PROVIDERS, STATUS_BADGE, TYPES } from './providers';
import Templates from './Templates';
import PartnerConnect from './PartnerConnect';
import SmsRegistration from './SmsRegistration';
import CatalogCard from './CatalogCard';
import WhatsappCallsCard from './WhatsappCallsCard';

export default function ChannelDetail() {
  const { channelId } = useParams();
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [tab, setTab] = useState('overview');
  const key = ['channel', workspace.id, channelId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/channels/${channelId}`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-96 rounded-xl" />;
  const ch = q.data.channel;
  const Icon = CHANNELS[ch.type]?.icon;
  const [variant, label] = STATUS_BADGE[ch.status] ?? STATUS_BADGE.active;
  const tabs = [
    { value: 'overview', label: 'Overview' },
    ...(ch.type === 'whatsapp'
      ? [
          {
            value: 'templates',
            label: 'Templates',
            count: Object.values(ch.templates ?? {}).reduce((a, b) => a + b, 0),
          },
        ]
      : []),
    ...(ch.type === 'whatsapp' ? [{ value: 'link', label: 'Link & QR' }] : []),
    ...(ch.type === 'whatsapp' ? [{ value: 'catalog', label: 'Catalogue' }] : []),
    ...(ch.type === 'whatsapp' ? [{ value: 'calls', label: 'Calls' }] : []),
    ...(ch.type === 'sms' && ch.provider !== 'platform_sms'
      ? [{ value: 'us', label: 'US registration' }]
      : []),
    ...(ch.isDemo ? [{ value: 'simulator', label: 'Simulator' }] : []),
  ];
  return (
    <div>
      <Link
        to={wsPath(workspace, 'channels')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Channels
      </Link>
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-2">
            {Icon && <Icon className="size-6 shrink-0 text-primary" aria-hidden />}
            <span className="truncate">{ch.name}</span>
          </span>
        }
        description={[
          ch.address,
          PROVIDERS[`${ch.type}:${ch.provider}`]?.name ?? (ch.isDemo ? 'Demo' : ch.provider),
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {ch.isDemo && (
              <Badge variant="secondary">
                <FlaskConical className="size-3" /> Demo
              </Badge>
            )}
            <Badge variant={variant}>{label}</Badge>
          </div>
        }
      />
      <Tabs tabs={tabs} value={tab} onChange={setTab} className="mb-6" />
      {tab === 'overview' && <Overview ch={ch} canManage={canManage} queryKey={key} />}
      {tab === 'templates' && <Templates channel={ch} canManage={canManage} />}
      {tab === 'link' && <ClickToChat ch={ch} />}
      {tab === 'catalog' && <CatalogCard ch={ch} canManage={canManage} />}
      {tab === 'calls' && <WhatsappCallsCard ch={ch} canManage={canManage} />}
      {tab === 'us' && <SmsRegistration channel={ch} canManage={canManage} />}
      {tab === 'simulator' && <Simulator ch={ch} />}
    </div>
  );
}

function Overview({ ch, canManage, queryKey }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [testing, setTesting] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const bots = useQuery({
    queryKey: ['bots', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bots`),
  });
  const url = `/w/${workspace.id}/channels/${ch.id}`;
  const meta = PROVIDERS[`${ch.type}:${ch.provider}`];

  const patch = async (body, msg) => {
    try {
      await api.patch(url, body);
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
      toast.success(msg);
    } catch (err) {
      toast.error(err.message);
    }
  };
  const test = async () => {
    setTesting(true);
    try {
      const r = await api.post(`${url}/test`);
      if (r.ok)
        toast.success('Connection works', { description: r.name ?? r.address ?? undefined });
      else toast.error('The provider rejected the connection', { description: r.error });
      qc.invalidateQueries({ queryKey });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setTesting(false);
    }
  };
  const disconnect = async () => {
    setRemoving(true);
    try {
      await api.del(url);
      qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
      toast.success('Channel disconnected');
      navigate(wsPath(workspace, 'channels'));
    } catch (err) {
      toast.error(err.message);
      setRemoving(false);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="min-w-0 space-y-4">
        {ch.provider === 'gupshup_partner' && ch.status === 'pending' && canManage && (
          <Card>
            <CardHeader>
              <CardTitle>Finish your WhatsApp signup</CardTitle>
              <CardDescription>
                {ch.address} is waiting for the WhatsApp signup (Facebook login and number
                verification). We connect it as soon as that’s done.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <PartnerConnect
                test={Boolean(ch.signup?.testMode)}
                resume={{ channel: ch, link: null }}
                onBack={() => {}}
                onDone={() => {
                  qc.invalidateQueries({ queryKey });
                  qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
                  toast.success('WhatsApp is live');
                }}
              />
            </CardContent>
          </Card>
        )}
        {ch.provider === 'platform_sms' && (
          <SenderCard ch={ch} canManage={canManage} url={url} queryKey={queryKey} />
        )}
        {ch.signup?.enteredNumber && (
          <Alert variant="warning" title="A different number was connected">
            You entered {ch.signup.enteredNumber}, but the WhatsApp signup connected {ch.address}.
            Customers should message {ch.address}.
          </Alert>
        )}
        {ch.lastError && (
          <Alert variant="danger" title="Last error from the provider">
            <span className="break-words">{ch.lastError}</span>
          </Alert>
        )}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Stat label="Conversations (30 days)" value={ch.conversations30d} />
          <Stat label="Failed sends (7 days)" value={ch.failed7d} />
          <Stat
            label="Last message"
            value={ch.lastSeenAt ? timeAgo(ch.lastSeenAt) : 'None yet'}
            className="col-span-2 sm:col-span-1"
          />
          {ch.smsUsage && (
            <Stat
              label="SMS this month"
              value={
                ch.smsUsage.limit == null
                  ? ch.smsUsage.used.toLocaleString()
                  : `${ch.smsUsage.used.toLocaleString()} / ${ch.smsUsage.limit.toLocaleString()}`
              }
              className="col-span-2 sm:col-span-3"
            />
          )}
          {ch.usage?.limit > 0 && (
            <Stat
              label="WhatsApp messages this month"
              value={`${ch.usage.sent.toLocaleString()} / ${ch.usage.limit.toLocaleString()}`}
              className="col-span-2 sm:col-span-3"
            />
          )}
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Settings</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Name">
              {(a) => (
                <Input
                  {...a}
                  defaultValue={ch.name}
                  disabled={!canManage}
                  onBlur={(e) =>
                    e.target.value.trim() &&
                    e.target.value !== ch.name &&
                    patch({ name: e.target.value.trim() }, 'Name saved')
                  }
                />
              )}
            </Field>
            <Field
              label="Assistant that answers"
              hint="Choose “No assistant” if only your team should reply here."
            >
              {(a) => (
                <Select
                  {...a}
                  value={ch.bot?.id ?? ''}
                  disabled={!canManage}
                  onChange={(e) => patch({ botId: e.target.value || null }, 'Assistant updated')}
                >
                  {(bots.data?.bots ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                  <option value="">No assistant (people answer)</option>
                </Select>
              )}
            </Field>
          </CardContent>
        </Card>
        {meta?.webhookHelp && ch.webhook?.url && (
          <Card>
            <CardHeader>
              <CardTitle>Webhook</CardTitle>
              <CardDescription>{meta.webhookHelp}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Snippet code={ch.webhook.url} />
              {ch.webhook.verifyToken && (
                <>
                  <p className="text-sm">Verify token</p>
                  <Snippet code={ch.webhook.verifyToken} />
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Connection</CardTitle>
            <CardDescription>
              {ch.provider === 'platform_sms'
                ? 'Texts go out through our SMS account. Nothing to set up.'
                : ch.isDemo
                  ? 'Demo channels simulate customers and delivery receipts. Nothing reaches real phones.'
                  : ch.webhook?.registered
                    ? 'We registered our webhook with the provider for you.'
                    : 'Messages arrive through the webhook on the left.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={test} loading={testing} disabled={!canManage}>
              <PlugZap className="size-4" /> Test connection
            </Button>
            {canManage && (
              <Button variant="outline" className="text-danger" onClick={() => setConfirm(true)}>
                <Unplug className="size-4" /> Disconnect
              </Button>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Good to know</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
              {ch.type === 'whatsapp' && (
                <li>
                  You can reply freely for 24 hours after a customer’s last message. After that,
                  send an approved template.
                </li>
              )}
              {ch.provider === 'platform_sms' && (
                <li>
                  Customers can’t reply to a sender name. Use it for missed-call text-backs,
                  reminders, order updates and campaigns; connect your own SMS provider for two-way
                  texting.
                </li>
              )}
              {['whatsapp', 'sms'].includes(ch.type) && ch.provider !== 'platform_sms' && (
                <li>
                  Customers who reply STOP are opted out automatically; START opts them back in.
                </li>
              )}
              {ch.type === 'sms' && (
                <li>
                  Long replies are split by the carrier and billed per segment (160 characters, or
                  70 with emoji).
                </li>
              )}
              {['telegram', 'line'].includes(ch.type) && (
                <li>
                  Only private chats with your account reach the inbox; group messages are ignored.
                </li>
              )}
              {ch.type === 'line' && (
                <li>
                  Replies are sent as LINE push messages, which count towards your LINE plan’s
                  monthly message allowance.
                </li>
              )}
              {ch.type === 'viber' && (
                <li>
                  Viber lets a bot message people who have subscribed to it or messaged it recently.
                </li>
              )}
              {ch.provider !== 'platform_sms' && (
                <li>Voice notes are transcribed so your assistant can answer them.</li>
              )}
            </ul>
          </CardContent>
        </Card>
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={disconnect}
        loading={removing}
        destructive
        title={`Disconnect ${ch.name}?`}
        description={`New ${TYPES[ch.type]?.label ?? ''} messages will stop arriving. Past conversations stay in your inbox. We delete the stored keys.`}
        confirmLabel="Disconnect"
      />
    </div>
  );
}

const SENDER_RE = /^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/;
const SENDER_BADGE = {
  pending: ['warning', 'Waiting for approval'],
  approved: ['success', 'Approved'],
  blocked: ['danger', 'Not approved'],
};

/** SMS through us (D-127): which sender name customers see, and asking for your own. */
function SenderCard({ ch, canManage, url, queryKey }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const s = ch.sender;
  const request = async (e) => {
    e.preventDefault();
    const v = name.trim();
    if (!SENDER_RE.test(v)) {
      setError('3–11 letters or digits, no spaces (for example MyShop).');
      return;
    }
    setBusy(true);
    try {
      await api.post(`${url}/sender`, { senderId: v });
      setName('');
      qc.invalidateQueries({ queryKey });
      toast.success('Sender name requested', {
        description: 'Approval usually takes 1–3 working days. We’ll let you know.',
      });
    } catch (err) {
      setError(err.details?.fields?.senderId ?? '');
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Sender name</CardTitle>
        <CardDescription>
          Customers see <strong className="text-foreground">{ch.address}</strong> as the sender of
          your texts. No SMS account or API key needed: texts go out through us and count against
          your plan’s SMS allowance.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {s && (
          <div className="flex flex-wrap items-center gap-2">
            <span>Your name {s.name}:</span>
            <Badge variant={SENDER_BADGE[s.status]?.[0]}>
              {SENDER_BADGE[s.status]?.[1] ?? s.status}
            </Badge>
          </div>
        )}
        {canManage && s?.status !== 'pending' && s?.status !== 'approved' && (
          <form onSubmit={request} className="flex flex-wrap items-end gap-2">
            <Field
              label={s ? 'Try another name' : 'Use your own name'}
              hint="3–11 letters or digits, like your business name"
              error={error}
              className="min-w-0 flex-1"
            >
              {(a) => (
                <Input
                  {...a}
                  value={name}
                  maxLength={11}
                  placeholder="MyShop"
                  onChange={(e) => {
                    setName(e.target.value);
                    setError('');
                  }}
                />
              )}
            </Field>
            <Button type="submit" loading={busy} className="shrink-0">
              Request
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

function ClickToChat({ ch }) {
  const { workspace } = useWorkspace();
  const [text, setText] = useState('Hi! I’d like to know more.');
  const [debounced, setDebounced] = useState(text);
  const q = useQuery({
    queryKey: ['ctc', workspace.id, ch.id, debounced],
    queryFn: () =>
      api.get(
        `/w/${workspace.id}/channels/${ch.id}/click-to-chat?text=${encodeURIComponent(debounced)}`,
      ),
    enabled: Boolean(ch.address),
  });
  if (!ch.address)
    return (
      <Alert variant="warning" title="No number yet">
        This channel doesn’t have a WhatsApp number yet.
      </Alert>
    );
  const qr = q.data ? `data:image/svg+xml;utf8,${encodeURIComponent(q.data.svg)}` : null;
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_16rem]">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Click-to-WhatsApp link</CardTitle>
          <CardDescription>
            Put it on Instagram, flyers, your website or Google Business Profile. It opens a chat
            with your number.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field
            label="Pre-filled message"
            optional
            hint="What the customer’s first message says. They can edit it before sending."
          >
            {(a) => (
              <Textarea
                {...a}
                rows={2}
                maxLength={500}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onBlur={() => setDebounced(text)}
              />
            )}
          </Field>
          {q.data && <Snippet code={q.data.link} />}
          <Button variant="outline" size="sm" onClick={() => setDebounced(text)}>
            <RefreshCw className="size-4" /> Update link
          </Button>
        </CardContent>
      </Card>
      <Card className="flex flex-col items-center p-4">
        {qr ? (
          <img
            src={qr}
            alt="QR code that opens a WhatsApp chat"
            className="size-52 rounded-lg bg-white p-2"
          />
        ) : (
          <Skeleton className="size-52" />
        )}
        {qr && (
          <a
            href={qr}
            download={`whatsapp-${ch.address.replace(/\D/g, '')}.svg`}
            className={buttonVariants({ variant: 'outline', size: 'sm', className: 'mt-3' })}
          >
            <Download className="size-4" /> Download QR
          </a>
        )}
      </Card>
    </div>
  );
}

function Simulator({ ch }) {
  const { workspace } = useWorkspace();
  const [from, setFrom] = useState(ch.type === 'telegram' ? '700000001' : '+2348030000001');
  const [name, setName] = useState('Chioma Eze');
  const [text, setText] = useState('Hello! Do you deliver to Yaba?');
  const [sending, setSending] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    setSending(true);
    try {
      await api.post(`/w/${workspace.id}/channels/${ch.id}/simulate`, { from, name, text });
      toast.success('Message sent as the customer', {
        description: 'Open the inbox to watch your assistant reply.',
      });
      setText('');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSending(false);
    }
  };
  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>Pretend to be a customer</CardTitle>
        <CardDescription>
          Messages go through the same pipeline as real ones: contact matching, AI reply, delivery
          receipts. Try “STOP” or “HELP” too.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={send} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={ch.type === 'telegram' ? 'Chat ID' : 'Customer number'}>
              {(a) => <Input {...a} value={from} onChange={(e) => setFrom(e.target.value)} />}
            </Field>
            <Field label="Customer name" optional>
              {(a) => <Input {...a} value={name} onChange={(e) => setName(e.target.value)} />}
            </Field>
          </div>
          <Field label="Message">
            {(a) => (
              <Textarea {...a} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
            )}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" loading={sending} disabled={!text.trim()}>
              <Send className="size-4" /> Send as customer
            </Button>
            <Link
              to={wsPath(workspace, 'inbox')}
              className={buttonVariants({ variant: 'outline' })}
            >
              Open inbox
            </Link>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
