import { Fragment, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Alert, Badge, EmptyState, Skeleton, Stat } from '@/components/ui/misc';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { SecretField, useGroup } from './Settings';

const REASON = {
  trial_ending: 'Trial ending',
  trial_last_day: 'Trial last day',
  renewal_reminder: 'Renewal reminder',
  payment_failed: 'Payment failed',
  action_required: 'Confirm payment',
  grace_ending: 'Grace period ending',
  downgraded: 'Moved to Free',
  pay_link: 'Pay link (on a call)',
  keys_trial_ending: 'AI trial ending',
  keys_trial_ended: 'AI trial ended',
  payment_received: 'Customer payment',
  usage_warning: 'Allowance nearly used',
  usage_exhausted: 'Allowance used up',
  connection_broken: 'Connection broken',
  customer_waiting: 'Customer waiting',
  fix_link: 'Fix link (on a call)',
};
const KIND = { sms: 'SMS', whatsapp: 'WhatsApp', call: 'AI call' };
const STATUS = {
  sent: 'success',
  completed: 'success',
  calling: 'default',
  queued: 'secondary',
  no_answer: 'warning',
  failed: 'danger',
  skipped: 'secondary',
};
const VAR = {
  workspace: 'business name',
  plan: 'plan',
  date: 'date',
  total: 'amount',
  graceUntil: 'last day of grace period',
  url: 'link',
  used: 'amount used',
  limit: 'allowance',
  what: 'what it counts',
  stopped: 'what stopped',
  problem: 'what broke',
  effect: 'what that means',
  customer: 'customer name',
  minutes: 'minutes waiting',
  question: 'their question',
};
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const OWNER = [
  'usage_warning',
  'usage_exhausted',
  'connection_broken',
  'customer_waiting',
  'fix_link',
];
const DEFAULT_TEMPLATE = (reason) => `${OWNER.includes(reason) ? 'owner' : 'billing'}_${reason}`;

/** Owner alerts (D-131): texts first, a short call only when it's still not fixed. */
function OwnerAlerts({ g, sw }) {
  const num = (path, label, options, hint, fmt = (n) => n) => (
    <Field label={label} hint={hint}>
      {(p) => (
        <Select {...p} {...g.bind(path, { type: 'number' })}>
          {options.map((n) => (
            <option key={n} value={n}>
              {fmt(n)}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
  const mins = (n) => (n >= 60 ? `${n / 60} h` : `${n} min`);
  return (
    <Card className="min-w-0 lg:col-span-2">
      <CardHeader>
        <CardTitle>Owner alerts</CardTitle>
        <CardDescription>
          A text first, and a short AI call only when it’s still not fixed: an allowance used up, an
          own AI key or WhatsApp connection that stopped working, a low balance on their own
          Voicebip account, or a customer who asked for a person and got no reply. One call per
          problem, never in quiet hours, and owners can switch each kind of call off.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {sw('ownerAlerts.enabled', 'Owner alerts')}
          {sw('ownerAlerts.usage', 'Allowances')}
          {sw('ownerAlerts.connections', 'Broken connections')}
          {sw('ownerAlerts.waiting', 'Customer waiting')}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {num(
            'ownerAlerts.warnAt',
            'Warn at',
            [75, 80, 90, 95],
            'Of a monthly allowance.',
            (n) => `${n}%`,
          )}
          {num(
            'ownerAlerts.callAfterMinutes',
            'Call if still not fixed after',
            [30, 60, 120, 240, 480],
            'Used up or broken.',
            mins,
          )}
          {num(
            'ownerAlerts.waitingMinutes',
            'Customer waiting: call after',
            [5, 10, 15, 30],
            'During opening hours.',
            mins,
          )}
          {num(
            'ownerAlerts.maxCallsPerDay',
            'Most calls a day per business',
            [0, 1, 2, 3, 5],
            null,
            (n) => (n === 0 ? 'Never call' : n),
          )}
          <Field label="Voicebip low balance" hint="Their own account, in its currency.">
            {(p) => (
              <Input
                {...p}
                type="number"
                min="0"
                {...g.bind('ownerAlerts.voicebipLowBalance', { type: 'number' })}
              />
            )}
          </Field>
        </div>
        <Button type="submit" loading={g.saving}>
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

function Log() {
  const [kind, setKind] = useState('');
  const [open, setOpen] = useState(null);
  const q = useQuery({
    queryKey: ['admin-outreach', kind],
    queryFn: () => api.get(`/admin/billing/outreach${kind ? `?kind=${kind}` : ''}`),
  });
  const d = q.data;
  const spend = (k) => {
    const rows = d?.month.filter((m) => m.kind === k) ?? [];
    return {
      count: rows.reduce((s, r) => s + r.count, 0),
      cost: rows.map((r) => formatMoney(r.cost, r.currency)).join(' + ') || '—',
    };
  };
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {['whatsapp', 'sms', 'call'].map((k) => {
          const s = spend(k);
          return (
            <Stat
              key={k}
              label={`${{ sms: 'SMS', whatsapp: 'WhatsApp', call: 'AI calls' }[k]} this month`}
              value={d ? s.count : '…'}
              hint={d ? `About ${s.cost}` : null}
            />
          );
        })}
        <Stat
          label="Call-backs requested"
          value={d ? d.callbacks : '…'}
          hint="Last 14 days. Owners who asked to talk to someone."
        />
      </div>
      <Card className="min-w-0">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <CardTitle>Messages and calls</CardTitle>
            <CardDescription>Every billing alert sent to an owner, newest first.</CardDescription>
          </div>
          <Select
            aria-label="Filter by type"
            className="w-40"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="">All types</option>
            <option value="whatsapp">WhatsApp</option>
            <option value="sms">SMS</option>
            <option value="call">AI calls</option>
          </Select>
        </CardHeader>
        <CardContent>
          {!d ? (
            <Skeleton className="h-48" />
          ) : !d.items.length ? (
            <EmptyState
              title="Nothing sent yet"
              description="Reminders appear here once owners verify their phone numbers."
            />
          ) : (
            <Table>
              <THead>
                <TR>
                  <TH>When</TH>
                  <TH>Workspace</TH>
                  <TH>Why</TH>
                  <TH>How</TH>
                  <TH>Status</TH>
                  <TH>Outcome</TH>
                  <TH className="text-right">Cost</TH>
                </TR>
              </THead>
              <TBody>
                {d.items.map((x) => (
                  <Fragment key={x.id}>
                    <TR>
                      <TD className="whitespace-nowrap text-muted-foreground">
                        {new Date(x.createdAt).toLocaleString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </TD>
                      <TD className="max-w-48 truncate">{x.workspace}</TD>
                      <TD>{REASON[x.reason] ?? x.reason}</TD>
                      <TD className="whitespace-nowrap">
                        {KIND[x.kind]} <span className="text-muted-foreground">{x.to}</span>
                      </TD>
                      <TD>
                        <Badge variant={STATUS[x.status]}>{x.status.replace('_', ' ')}</Badge>
                      </TD>
                      <TD className="min-w-56">
                        {x.kind === 'call' ? (
                          <span>
                            {x.summary ?? 'Calling…'}
                            {x.callbackRequested && (
                              <Badge variant="warning" className="ml-2">
                                Call back
                              </Badge>
                            )}
                            {x.transcript.length > 0 && (
                              <Button
                                variant="link"
                                size="sm"
                                className="ml-1 h-auto p-0"
                                onClick={() => setOpen(open === x.id ? null : x.id)}
                              >
                                {open === x.id ? 'Hide transcript' : 'Transcript'}
                              </Button>
                            )}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">{x.detail ?? '—'}</span>
                        )}
                      </TD>
                      <TD className="whitespace-nowrap text-right tabular-nums">
                        {x.cost ? formatMoney(x.cost, x.currency) : '—'}
                      </TD>
                    </TR>
                    {open === x.id && (
                      <TR>
                        <TD colSpan={7} className="bg-muted/40">
                          <ol className="space-y-1.5 text-sm">
                            {x.transcript.map((t, i) => (
                              <li key={i}>
                                <span className="font-medium">
                                  {t.role === 'ai' ? 'Assistant' : 'Owner'}:
                                </span>{' '}
                                {t.text}
                              </li>
                            ))}
                          </ol>
                        </TD>
                      </TR>
                    )}
                  </Fragment>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

function TestSend({ available }) {
  const [to, setTo] = useState('');
  const t = useMutation({
    mutationFn: (kind) => api.post('/admin/billing/outreach/test', { kind, to }),
    onSuccess: (r) => toast.success(r.demo ? 'Sent (Demo Mode: nothing left the server)' : 'Sent'),
    onError: (e) => toast.error(e.message),
  });
  return (
    <div className="flex flex-wrap items-end gap-3">
      <Field label="Send a test to" className="min-w-0 flex-1 basis-48">
        {(p) => (
          <Input
            {...p}
            type="tel"
            placeholder="+234 803 555 0100"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        )}
      </Field>
      <Button
        variant="outline"
        disabled={!available.sms || to.length < 6}
        loading={t.isPending && t.variables === 'sms'}
        onClick={() => t.mutate('sms')}
      >
        Test SMS
      </Button>
      <Button
        variant="outline"
        disabled={!available.whatsapp || to.length < 6}
        loading={t.isPending && t.variables === 'whatsapp'}
        onClick={() => t.mutate('whatsapp')}
      >
        Test WhatsApp
      </Button>
    </div>
  );
}

export default function BillingOutreach({ settings, secrets }) {
  const g = useGroup('billingOutreach', settings.billingOutreach);
  const v = g.values;
  const status = useQuery({
    queryKey: ['admin-outreach', ''],
    queryFn: () => api.get('/admin/billing/outreach'),
  });
  const available = status.data?.available ?? {};
  const templates = status.data?.templates ?? {};
  const sw = (path, label) => (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-medium">{label}</span>
      <Switch
        label={label}
        checked={Boolean(path.split('.').reduce((o, k) => o?.[k], v))}
        onChange={(x) => g.setPath(path, x)}
      />
    </div>
  );
  return (
    <div className="space-y-4">
      {available.demo && (
        <Alert
          variant="warning"
          title="Demo Mode: reminders and calls are simulated until the senders below are set up."
        />
      )}
      <form onSubmit={g.save} className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Reminders on the owner’s phone</CardTitle>
            <CardDescription>
              Sent to the workspace owner’s verified number only, alongside the email. Owners can
              switch each one off in Settings → Notifications.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {sw('enabled', 'Phone alerts for everyone (master switch)')}
            <hr className="border-border" />
            {sw('whatsapp.enabled', 'WhatsApp (tried first)')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Phone number ID"
                hint="Meta → WhatsApp → API setup."
                error={g.errors['whatsapp.phoneNumberId']}
              >
                {(p) => <Input {...p} {...g.bind('whatsapp.phoneNumberId')} inputMode="numeric" />}
              </Field>
              <Field label="Template language">
                {(p) => <Input {...p} {...g.bind('whatsapp.language')} />}
              </Field>
            </div>
            <SecretField
              secretKey="billingOutreach.whatsapp.accessToken"
              label="Access token (system user)"
              status={secrets['billingOutreach.whatsapp.accessToken']}
            />
            <hr className="border-border" />
            {sw('sms.enabled', 'SMS (when WhatsApp isn’t available)')}
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Provider">
                {(p) => (
                  <Select {...p} {...g.bind('sms.provider')}>
                    <option value="termii">Termii</option>
                    <option value="africastalking">Africa’s Talking</option>
                    <option value="twilio">Twilio</option>
                  </Select>
                )}
              </Field>
              <Field
                label={v.sms?.provider === 'twilio' ? 'From number' : 'Sender ID'}
                hint={v.sms?.provider === 'termii' ? 'Approved by Termii.' : null}
              >
                {(p) => <Input {...p} {...g.bind('sms.senderId')} />}
              </Field>
              {v.sms?.provider !== 'termii' && (
                <Field label={v.sms?.provider === 'twilio' ? 'Account SID' : 'Username'}>
                  {(p) => <Input {...p} {...g.bind('sms.username')} />}
                </Field>
              )}
            </div>
            <SecretField
              secretKey="billingOutreach.sms.apiKey"
              label={v.sms?.provider === 'twilio' ? 'Auth token' : 'API key'}
              status={secrets['billingOutreach.sms.apiKey']}
            />
            <TestSend available={available} />
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>AI billing calls</CardTitle>
            <CardDescription>
              For urgent moments: the first failed payment, the day before a plan moves to Free and
              the trial’s last day. The assistant texts the pay link, notes call-back requests and
              answers simple billing questions. Uses the keys in Admin → Voice.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {sw('calls.enabled', 'AI billing calls')}
            {sw('calls.paymentCalls', 'Let businesses get a call when a customer pays')}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Provider">
                {(p) => (
                  <Select {...p} {...g.bind('calls.provider')}>
                    <option value="telnyx">Telnyx</option>
                    <option value="signals">Signals</option>
                    <option value="twilio">Twilio</option>
                  </Select>
                )}
              </Field>
              <Field
                label="Call from (your platform number)"
                error={g.errors['calls.from']}
                hint="E.164, e.g. +2342012345678"
              >
                {(p) => <Input {...p} {...g.bind('calls.from')} type="tel" />}
              </Field>
              {v.calls?.provider === 'telnyx' && (
                <Field label="TeXML application ID" hint="The app the number is assigned to.">
                  {(p) => <Input {...p} {...g.bind('calls.appId')} />}
                </Field>
              )}
              <Field label="Most calls per billing problem">
                {(p) => (
                  <Select {...p} {...g.bind('calls.maxPerIssue', { type: 'number' })}>
                    {[0, 1, 2, 3].map((n) => (
                      <option key={n} value={n}>
                        {n === 0 ? 'Never call' : n}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                label="Payment calls: pause between rounds"
                hint="When nobody on a team presses 1."
              >
                {(p) => (
                  <Select {...p} {...g.bind('calls.paymentRetryMinutes', { type: 'number' })}>
                    {[1, 2, 3, 5, 10].map((n) => (
                      <option key={n} value={n}>{`${n} min`}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Payment calls: most calls per payment">
                {(p) => (
                  <Select {...p} {...g.bind('calls.paymentMaxCalls', { type: 'number' })}>
                    {[1, 2, 3, 4, 6, 8, 10].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                label="Quiet from"
                hint="Owner’s local time. Texts and calls wait until morning."
              >
                {(p) => (
                  <Select {...p} {...g.bind('calls.quietStart', { type: 'number' })}>
                    {HOURS.map((h) => (
                      <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Quiet until">
                {(p) => (
                  <Select {...p} {...g.bind('calls.quietEnd', { type: 'number' })}>
                    {HOURS.map((h) => (
                      <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="SMS cost (₦, kobo)" hint="For the spend estimate.">
                {(p) => (
                  <Input {...p} type="number" {...g.bind('costs.sms.NGN', { type: 'number' })} />
                )}
              </Field>
              <Field label="WhatsApp cost (₦, kobo)">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    {...g.bind('costs.whatsapp.NGN', { type: 'number' })}
                  />
                )}
              </Field>
              <Field label="Call minute (₦, kobo)">
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    {...g.bind('costs.callMinute.NGN', { type: 'number' })}
                  />
                )}
              </Field>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant={available.whatsapp ? 'success' : 'secondary'}>
                WhatsApp {available.whatsapp ? 'ready' : 'not set up'}
              </Badge>
              <Badge variant={available.sms ? 'success' : 'secondary'}>
                SMS {available.sms ? 'ready' : 'not set up'}
              </Badge>
              <Badge variant={available.calls ? 'success' : 'secondary'}>
                Calls {available.calls ? 'ready' : 'not set up'}
              </Badge>
            </div>
            <Button type="submit" loading={g.saving}>
              Save
            </Button>
          </CardContent>
        </Card>
        <OwnerAlerts g={g} sw={sw} />
      </form>
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>WhatsApp templates to create</CardTitle>
          <CardDescription>
            Create these as Utility templates in WhatsApp Manager, with the body variables in this
            order ({'{{1}}'}, {'{{2}}'}…). Until they’re approved, owners get SMS instead.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y divide-border">
            {Object.entries(templates).map(([reason, vars]) => (
              <li
                key={reason}
                className="grid gap-1 py-2.5 text-sm sm:grid-cols-[10rem_14rem_minmax(0,1fr)] sm:gap-4"
              >
                <span className="font-medium">{REASON[reason]}</span>
                <span className="font-mono text-xs break-all sm:pt-0.5">
                  {v.whatsapp?.templates?.[reason] ?? DEFAULT_TEMPLATE(reason)}
                </span>
                <span className="min-w-0 text-muted-foreground">
                  {vars.map((x, k) => `{{${k + 1}}} ${VAR[x] ?? x}`).join(', ')}
                </span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      <Log />
    </div>
  );
}
