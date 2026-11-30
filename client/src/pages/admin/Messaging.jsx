import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Circle } from 'lucide-react';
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
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/table';
import { Snippet } from '@/pages/app/channels/common';
import { SecretField, useGroup } from './Settings';

const PROVIDER_ROWS = [
  ['whatsapp.meta', 'WhatsApp · Embedded Signup (Meta Tech Provider)'],
  ['whatsapp.gupshup', 'WhatsApp · Gupshup (pay as you go, cheapest)'],
  ['whatsapp.dialog360', 'WhatsApp · 360dialog'],
  ['whatsapp.twilio', 'WhatsApp · Twilio'],
  ['whatsapp.manual', 'WhatsApp · customer’s own Meta app'],
  ['sms.termii', 'SMS · Termii'],
  ['sms.africastalking', 'SMS · Africa’s Talking'],
  ['sms.twilio', 'SMS · Twilio'],
  ['telegram', 'Telegram bots'],
  ['messenger', 'Facebook Messenger (needs App Review)'],
  ['instagram', 'Instagram DMs (needs App Review)'],
];
const get = (o, p) => p.split('.').reduce((a, k) => a?.[k], o);

function Providers({ g }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Providers workspaces can connect</CardTitle>
        <CardDescription>
          Turn off anything you haven’t set up. Demo channels follow DEMO_MODE.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-border">
        <div className="pb-4">
          <Field
            label="Recommended WhatsApp option"
            hint="Shown first with a “Recommended” badge. Auto picks Meta signup when it’s configured, then 360dialog one-click, then Gupshup."
          >
            {(a) => (
              <Select
                {...a}
                value={g.values.recommended?.whatsapp ?? 'auto'}
                onChange={(e) => g.setPath('recommended.whatsapp', e.target.value)}
              >
                <option value="auto">Auto</option>
                <option value="meta">Official signup (Meta)</option>
                <option value="dialog360">360dialog</option>
                <option value="gupshup">Gupshup</option>
                <option value="twilio">Twilio</option>
              </Select>
            )}
          </Field>
        </div>
        {PROVIDER_ROWS.map(([path, label]) => (
          <div key={path} className="flex items-center justify-between gap-4 py-3">
            <span className="text-sm">{label}</span>
            <Switch
              label={label}
              checked={Boolean(get(g.values.providers, path))}
              onChange={(v) => g.setPath(`providers.${path}`, v)}
            />
          </div>
        ))}
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={(e) =>
            g.save(e, (v) => ({ providers: v.providers, recommended: v.recommended }))
          }
          loading={g.saving}
        >
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

function MetaSetup({ g, secrets }) {
  const q = useQuery({
    queryKey: ['admin-messaging-checklist'],
    queryFn: () => api.get('/admin/messaging/checklist'),
  });
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <div className="min-w-0 space-y-4">
        <Alert variant="info" title="Waiting for Meta’s review?">
          Businesses can connect today through approved partners: Gupshup (pay as you go, cheapest),
          360dialog (one-click once you add your partner ID under Gateways) or Twilio. Set the
          recommended option under Providers. When Meta approves you, fill in this page and the
          official signup moves to the top automatically.
        </Alert>
        <Card>
          <CardHeader>
            <CardTitle>Meta app</CardTitle>
            <CardDescription>
              Lets businesses connect WhatsApp with a Facebook login (Embedded Signup). Values from
              developers.facebook.com.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="App ID" error={g.errors['meta.appId']}>
              {(a) => <Input {...a} {...g.bind('meta.appId')} inputMode="numeric" />}
            </Field>
            <Field label="Embedded Signup configuration ID" error={g.errors['meta.configId']}>
              {(a) => <Input {...a} {...g.bind('meta.configId')} inputMode="numeric" />}
            </Field>
            <Field
              label="Graph API version"
              hint="Check Meta’s changelog before changing"
              error={g.errors['meta.graphVersion']}
            >
              {(a) => <Input {...a} {...g.bind('meta.graphVersion')} />}
            </Field>
            <Field label="JS SDK version" error={g.errors['meta.sdkVersion']}>
              {(a) => <Input {...a} {...g.bind('meta.sdkVersion')} />}
            </Field>
            <Field
              label="Graph API base URL"
              className="sm:col-span-2"
              error={g.errors['meta.graphBase']}
            >
              {(a) => <Input {...a} {...g.bind('meta.graphBase')} />}
            </Field>
            <div className="flex items-center justify-between gap-4 sm:col-span-2">
              <span className="text-sm">
                Coexistence: let businesses keep using the WhatsApp Business app on the same number
                (skips phone registration)
              </span>
              <Switch
                label="Coexistence"
                checked={Boolean(g.values.meta?.coexistence)}
                onChange={(v) => g.setPath('meta.coexistence', v)}
              />
            </div>
          </CardContent>
          <CardFooter className="justify-end">
            <Button onClick={(e) => g.save(e, (v) => ({ meta: v.meta }))} loading={g.saving}>
              Save
            </Button>
          </CardFooter>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Meta secrets</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <SecretField
              secretKey="messaging.meta.appSecret"
              label="App secret"
              status={secrets['messaging.meta.appSecret']}
              hint="Verifies webhook signatures and exchanges signup codes."
            />
            <SecretField
              secretKey="messaging.meta.webhookVerifyToken"
              label="Webhook verify token"
              status={secrets['messaging.meta.webhookVerifyToken']}
              hint="Any random string; paste the same value in the Meta app."
            />
            <SecretField
              secretKey="messaging.meta.systemUserToken"
              label="System user token"
              status={secrets['messaging.meta.systemUserToken']}
              hint="Optional."
            />
          </CardContent>
        </Card>
      </div>
      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Setup checklist</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {q.isLoading ? (
              <Skeleton className="h-40" />
            ) : (
              <>
                {!q.data.webhook.https && (
                  <Alert variant="warning" title="Meta needs HTTPS">
                    APP_URL isn’t HTTPS, so Meta can’t deliver webhooks here. Use your live domain.
                  </Alert>
                )}
                <div className="space-y-1.5">
                  <p className="text-sm font-medium">Webhook callback URL</p>
                  <Snippet code={q.data.webhook.callbackUrl} />
                </div>
                <ol className="space-y-3">
                  {q.data.steps.map((s) => (
                    <li key={s.key} className="flex gap-2.5">
                      {s.done ? (
                        <CheckCircle2
                          className="mt-0.5 size-4 shrink-0 text-success"
                          aria-label="Done"
                        />
                      ) : (
                        <Circle
                          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                          aria-label="To do"
                        />
                      )}
                      <span className="min-w-0 text-sm">
                        <span className="font-medium">{s.label}</span>
                        <span className="block break-words text-xs text-muted-foreground">
                          {s.help}
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
                {q.data.channels.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {q.data.channels.map((c) => (
                      <Badge key={`${c.type}:${c.provider}`} variant="secondary">
                        {c.type} · {c.provider}: {c.count}
                      </Badge>
                    ))}
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Gateways({ g, secrets }) {
  const field = (path, label, hint) => (
    <Field key={path} label={label} hint={hint} error={g.errors[path]}>
      {(a) => <Input {...a} {...g.bind(path)} />}
    </Field>
  );
  return (
    <div className="space-y-4">
      <Alert variant="info" title="Check provider docs before changing base URLs">
        Defaults were set from public documentation. Keep them unless a provider announces a change.
      </Alert>
      <Card>
        <CardHeader>
          <CardTitle>360dialog</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {field('dialog360.partnerId', 'Partner ID', 'Shows a “Connect with 360dialog” link')}
          {field('dialog360.baseUrl', 'WhatsApp API base URL')}
          {field('dialog360.hubBase', 'Hub URL')}
          {field('dialog360.partnerApiBase', 'Partner API base URL')}
          <Dialog360Redirect />
          <SecretField
            secretKey="messaging.dialog360.partnerApiKey"
            label="Partner API key"
            status={secrets['messaging.dialog360.partnerApiKey']}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Twilio</CardTitle>
          <CardDescription>
            The ISV account is used to register US A2P 10DLC brands for workspaces.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {field('twilio.apiBase', 'REST API base URL')}
          {field('twilio.messagingBase', 'Messaging API base URL')}
          {field('twilio.isvAccountSid', 'ISV Account SID', 'Optional')}
          <SecretField
            secretKey="messaging.twilio.isvAuthToken"
            label="ISV auth token"
            status={secrets['messaging.twilio.isvAuthToken']}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Termii, Africa’s Talking, Telegram</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {field('gupshup.baseUrl', 'Gupshup API base URL')}
          {field(
            'termii.baseUrl',
            'Termii base URL',
            'Your account’s regional URL from the Termii dashboard',
          )}
          <Field label="Termii route">
            {(a) => (
              <Select {...a} {...g.bind('termii.channel')}>
                <option value="generic">generic</option>
                <option value="dnd">dnd (reaches DND numbers)</option>
              </Select>
            )}
          </Field>
          {field('africastalking.baseUrl', 'Africa’s Talking base URL')}
          {field('telegram.apiBase', 'Telegram Bot API base URL')}
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            onClick={(e) =>
              g.save(e, (v) => ({
                dialog360: v.dialog360,
                gupshup: v.gupshup,
                twilio: v.twilio,
                termii: v.termii,
                africastalking: v.africastalking,
                telegram: v.telegram,
              }))
            }
            loading={g.saving}
          >
            Save
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

function Fees({ g }) {
  const rates = g.values.feeRates;
  const [country, setCountry] = useState('');
  const setRate = (c, k, v) => g.setPath(`feeRates.countries.${c}.${k}`, Number(v));
  return (
    <Card>
      <CardHeader>
        <CardTitle>WhatsApp fee rates (USD per message)</CardTitle>
        <CardDescription>
          Used by the dashboard’s fee estimator. Update them from Meta’s published rate card.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Rates last updated">
            {(a) => <Input {...a} {...g.bind('feeRates.updatedAt')} placeholder="2026-11" />}
          </Field>
          <Field label="Note shown to customers">
            {(a) => <Input {...a} {...g.bind('feeRates.currencyNote')} />}
          </Field>
        </div>
        <Table>
          <THead>
            <TR>
              <TH>Country</TH>
              <TH>Marketing</TH>
              <TH>Utility</TH>
              <TH>Authentication</TH>
              <TH>Service</TH>
            </TR>
          </THead>
          <TBody>
            {Object.entries(rates.countries).map(([c, r]) => (
              <TR key={c}>
                <TD className="font-medium">{c}</TD>
                {['marketing', 'utility', 'authentication', 'service'].map((k) => (
                  <TD key={k}>
                    <Input
                      aria-label={`${c} ${k}`}
                      type="number"
                      step="0.0001"
                      min="0"
                      className="w-28"
                      value={r[k] ?? 0}
                      onChange={(e) => setRate(c, k, e.target.value)}
                    />
                  </TD>
                ))}
              </TR>
            ))}
          </TBody>
        </Table>
        <div className="flex gap-2">
          <Input
            aria-label="Country code"
            className="w-28"
            maxLength={2}
            placeholder="e.g. EG"
            value={country}
            onChange={(e) => setCountry(e.target.value.toUpperCase())}
          />
          <Button
            variant="outline"
            disabled={!/^[A-Z]{2}$/.test(country) || rates.countries[country]}
            onClick={() => {
              g.setPath(`feeRates.countries.${country}`, {
                marketing: 0,
                utility: 0,
                authentication: 0,
                service: 0,
              });
              setCountry('');
            }}
          >
            Add country
          </Button>
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={(e) =>
            g.save(e, (v) => ({
              feeRates: {
                updatedAt: v.feeRates.updatedAt,
                currencyNote: v.feeRates.currencyNote,
                countries: v.feeRates.countries,
              },
            }))
          }
          loading={g.saving}
        >
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

function Keywords({ g }) {
  const list = (k) => ({
    value: (g.values.keywords[k] ?? []).join(', '),
    onChange: (e) =>
      g.setPath(
        `keywords.${k}`,
        e.target.value
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      ),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Opt-out keywords (SMS and WhatsApp)</CardTitle>
        <CardDescription>
          {
            'Replies use {{business}} for the workspace name. Carriers expect STOP and HELP to work.'
          }
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Field label="Stop words">{(a) => <Input {...a} {...list('stop')} />}</Field>
        <Field label="Stop reply" error={g.errors['keywords.stopReply']}>
          {(a) => <Textarea {...a} rows={2} {...g.bind('keywords.stopReply')} />}
        </Field>
        <Field label="Start words">{(a) => <Input {...a} {...list('start')} />}</Field>
        <Field label="Start reply">
          {(a) => <Textarea {...a} rows={2} {...g.bind('keywords.startReply')} />}
        </Field>
        <Field label="Help words">{(a) => <Input {...a} {...list('help')} />}</Field>
        <Field label="Help reply">
          {(a) => <Textarea {...a} rows={2} {...g.bind('keywords.helpReply')} />}
        </Field>
      </CardContent>
      <CardFooter className="justify-end">
        <Button onClick={(e) => g.save(e, (v) => ({ keywords: v.keywords }))} loading={g.saving}>
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

function Body({ data }) {
  const [tab, setTab] = useState('meta');
  const g = useGroup('messaging', data.settings.messaging);
  return (
    <>
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'meta', label: 'WhatsApp (Meta)' },
          { value: 'providers', label: 'Providers' },
          { value: 'gateways', label: 'Gateways' },
          { value: 'fees', label: 'Fee rates' },
          { value: 'keywords', label: 'Opt-out' },
        ]}
      />
      {tab === 'meta' && <MetaSetup g={g} secrets={data.secrets} />}
      {tab === 'providers' && <Providers g={g} />}
      {tab === 'gateways' && <Gateways g={g} secrets={data.secrets} />}
      {tab === 'fees' && <Fees g={g} />}
      {tab === 'keywords' && <Keywords g={g} />}
    </>
  );
}

export default function AdminMessaging() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => api.get('/admin/settings'),
  });
  return (
    <div>
      <PageHeader
        title="Messaging"
        description="WhatsApp, SMS and Telegram providers for every workspace."
      />
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <Body data={data} />
      )}
    </div>
  );
}

/** One click: tell 360dialog to send businesses back to our callback page after signup. */
function Dialog360Redirect() {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.post('/admin/messaging/360dialog/redirect');
      setUrl(r.url);
      toast.success('360dialog will send businesses back to your dashboard');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 sm:col-span-2">
      <p className="text-sm text-muted-foreground">
        After saving the partner ID and key, register the return address once. Businesses then
        connect WhatsApp in one click (no API keys to copy).
      </p>
      <Button variant="outline" onClick={run} loading={busy}>
        Register return URL with 360dialog
      </Button>
      {url && <Snippet code={url} />}
    </div>
  );
}
