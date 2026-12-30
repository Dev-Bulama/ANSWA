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
  ['whatsapp.gupshup_partner', 'WhatsApp · Enter your number (your Gupshup partner account)'],
  ['whatsapp.gupshup', 'WhatsApp · Gupshup (business’s own keys)'],
  ['whatsapp.dialog360', 'WhatsApp · 360dialog'],
  ['whatsapp.twilio', 'WhatsApp · Twilio'],
  ['whatsapp.manual', 'WhatsApp · customer’s own Meta app'],
  ['sms.termii', 'SMS · Termii'],
  ['sms.africastalking', 'SMS · Africa’s Talking'],
  ['sms.twilio', 'SMS · Twilio'],
  ['telegram', 'Telegram bots'],
  ['line', 'LINE Official Accounts'],
  ['viber', 'Viber bots'],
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
                <option value="gupshup_partner">Gupshup: enter your number</option>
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
              Lets businesses connect WhatsApp (Embedded Signup) and their Facebook Page + Instagram
              with a Facebook login. Values from developers.facebook.com.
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
              label="Pages configuration ID"
              optional
              hint="Facebook Login for Business config for Facebook & Instagram. Empty = classic login with the permission list."
              error={g.errors['meta.pagesConfigId']}
            >
              {(a) => <Input {...a} {...g.bind('meta.pagesConfigId')} inputMode="numeric" />}
            </Field>
            <Field
              label="Ads configuration ID"
              optional
              hint="Facebook Login for Business config with ads_management, ads_read, pages_manage_ads and business_management, for WhatsApp ads. Empty = classic login."
              error={g.errors['meta.adsConfigId']}
            >
              {(a) => <Input {...a} {...g.bind('meta.adsConfigId')} inputMode="numeric" />}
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

const PARTNER_MODES = [
  ['off', 'Off: businesses can’t use Gupshup'],
  ['platform', 'Platform setup: businesses just enter their number'],
  ['own', 'Own keys: businesses paste their own Gupshup API key'],
  ['both', 'Both: number signup first, own keys as an option'],
];

/** The platform's Gupshup partner account: "enter your number" WhatsApp signup for businesses (D-085). */
function GupshupPartner({ g, secrets }) {
  const wa = g.values.providers?.whatsapp ?? {};
  const mode = wa.gupshup_partner ? (wa.gupshup ? 'both' : 'platform') : wa.gupshup ? 'own' : 'off';
  const setMode = (m) => {
    g.setPath('providers.whatsapp.gupshup_partner', m === 'platform' || m === 'both');
    g.setPath('providers.whatsapp.gupshup', m === 'own' || m === 'both');
  };
  const p = g.values.gupshupPartner ?? {};
  const [testing, setTesting] = useState(false);
  const ready =
    secrets['messaging.gupshupPartner.universalToken']?.set ||
    (p.email && secrets['messaging.gupshupPartner.clientSecret']?.set);
  const test = async () => {
    setTesting(true);
    try {
      const r = await api.post('/admin/messaging/gupshup-partner/test');
      if (r.ok) toast.success('Gupshup accepted the partner credentials');
      else toast.error('Gupshup refused the credentials', { description: r.error });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setTesting(false);
    }
  };
  const field = (path, label, hint, props = {}) => (
    <Field key={path} label={label} hint={hint} error={g.errors[path]}>
      {(a) => <Input {...a} {...g.bind(path, props)} />}
    </Field>
  );
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>How businesses connect WhatsApp through Gupshup</CardTitle>
          <CardDescription>
            With the platform setup, a business types its WhatsApp number, logs in with Facebook in
            Gupshup’s signup window and verifies the number. We create its Gupshup app under your
            partner account, point the webhooks here and turn the AI on. Messages are billed to your
            partner wallet, so each business has a monthly cap.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Mode">
            {(a) => (
              <Select {...a} value={mode} onChange={(e) => setMode(e.target.value)}>
                {PARTNER_MODES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {(mode === 'platform' || mode === 'both') && !ready && !p.testMode && (
            <Alert variant="warning" title="Not offered to businesses yet">
              Add the partner login email and client secret (or a Universal Token) below, or turn on
              test mode, then save.
            </Alert>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {field(
              'gupshupPartner.email',
              'Partner login email',
              'The admin user of your Partner Portal',
            )}
            {field(
              'gupshupPartner.partnerId',
              'Partner ID',
              'Lets us mint a Universal Token for you',
            )}
            {field(
              'gupshupPartner.monthlyMessageCap',
              'Messages per business per month',
              '0 = no limit. You can raise it for one business in Admin → Workspaces.',
              { type: 'number' },
            )}
            {field('gupshupPartner.walletId', 'Wallet ID', 'Optional: the wallet new apps bill to')}
            {field(
              'gupshupPartner.appPrefix',
              'App name prefix',
              'Optional, letters and digits: helps you spot your apps in Gupshup',
            )}
            {field('gupshupPartner.lang', 'Signup page language', 'e.g. en')}
            {field('gupshupPartner.baseUrl', 'Partner API base URL')}
          </div>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
            <span className="min-w-0 text-sm">
              <span className="block font-medium">Test mode</span>
              <span className="block text-muted-foreground">
                Simulates Gupshup (no calls, nothing sent to real phones) so you can try the whole
                flow before your partner account is approved. Needs Demo Mode.
              </span>
            </span>
            <Switch
              label="Test mode"
              checked={Boolean(p.testMode)}
              onChange={(v) => g.setPath('gupshupPartner.testMode', v)}
            />
          </div>
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={test} loading={testing} disabled={!ready}>
            Test connection
          </Button>
          <Button
            onClick={(e) =>
              g.save(e, (v) => ({ providers: v.providers, gupshupPartner: v.gupshupPartner }))
            }
            loading={g.saving}
          >
            Save
          </Button>
        </CardFooter>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Partner credentials</CardTitle>
          <CardDescription>
            From the Gupshup Partner Portal → Settings. Encrypted, never shown again.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <SecretField
            secretKey="messaging.gupshupPartner.clientSecret"
            label="Client secret"
            hint="Security wizard → Client secret (renew at least every 90 days)"
            status={secrets['messaging.gupshupPartner.clientSecret']}
          />
          <SecretField
            secretKey="messaging.gupshupPartner.universalToken"
            label="Universal Token"
            hint="Optional: Universal Token Management. Leave empty to mint one automatically."
            status={secrets['messaging.gupshupPartner.universalToken']}
          />
          <SecretField
            secretKey="messaging.gupshupPartner.appToken"
            label="Partner App Token (legacy)"
            hint="Optional, older partner accounts only"
            status={secrets['messaging.gupshupPartner.appToken']}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Before you switch it on</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>A Gupshup Partner account with embedded signup (Solution ID) approved.</li>
            <li>
              Your business verified with Meta (Gupshup guides you as a Tech Provider partner).
            </li>
            <li>Wallet funded: WhatsApp fees of every business’s messages come from it.</li>
            <li>
              Client secret saved above, and Universal Token minting enabled (or a token pasted).
            </li>
            <li>“Test connection” succeeds, then choose a mode and save.</li>
          </ol>
        </CardContent>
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

// Prepaid SMS credit packs businesses buy once their plan's SMS are used up (D-156).
const PACK_DEFAULTS = [
  { units: 500, prices: { NGN: 275000, USD: 300 } },
  { units: 2000, prices: { NGN: 1000000, USD: 1000 } },
  { units: 10000, prices: { NGN: 4500000, USD: 4500 } },
];
function SmsCreditPacks({ g }) {
  const c = g.values.platformSms?.credits ?? {};
  const packs = c.packs ?? PACK_DEFAULTS;
  const setPack = (i, patch) =>
    g.setPath(
      'platformSms.credits.packs',
      packs.map((p, k) =>
        k === i ? { ...p, ...patch, prices: { ...p.prices, ...patch.prices } } : p,
      ),
    );
  const major = (v) => (v == null ? '' : String(Number(v) / 100));
  const minor = (v) => Math.max(0, Math.round(Number(v || 0) * 100));
  return (
    <Card>
      <CardHeader>
        <CardTitle>SMS credit packs</CardTitle>
        <CardDescription>
          Businesses buy these (card, bank transfer…) when their plan’s monthly SMS run out. 1
          credit = one 160-character SMS; credits never expire. Price them above your Termii cost.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
          <span className="min-w-0 text-sm font-medium">Sell SMS credits</span>
          <Switch
            label="Sell SMS credits"
            checked={c.enabled !== false}
            onChange={(v) => g.setPath('platformSms.credits.enabled', v)}
          />
        </div>
        {packs.map((p, i) => (
          <div
            key={i}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2"
          >
            <Field label={i ? '' : 'SMS'}>
              {(a) => (
                <Input
                  {...a}
                  aria-label={`Pack ${i + 1} SMS`}
                  type="number"
                  min={1}
                  value={p.units}
                  onChange={(e) => setPack(i, { units: Math.max(1, Number(e.target.value) || 1) })}
                />
              )}
            </Field>
            <Field label={i ? '' : 'Price (₦)'}>
              {(a) => (
                <Input
                  {...a}
                  aria-label={`Pack ${i + 1} price in naira`}
                  type="number"
                  min={0}
                  value={major(p.prices?.NGN)}
                  onChange={(e) => setPack(i, { prices: { NGN: minor(e.target.value) } })}
                />
              )}
            </Field>
            <Field label={i ? '' : 'Price ($)'}>
              {(a) => (
                <Input
                  {...a}
                  aria-label={`Pack ${i + 1} price in dollars`}
                  type="number"
                  min={0}
                  step="0.01"
                  value={major(p.prices?.USD)}
                  onChange={(e) => setPack(i, { prices: { USD: minor(e.target.value) } })}
                />
              )}
            </Field>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove pack ${i + 1}`}
              onClick={() =>
                g.setPath(
                  'platformSms.credits.packs',
                  packs.filter((_, k) => k !== i),
                )
              }
            >
              Remove
            </Button>
          </div>
        ))}
        {packs.length < 8 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              g.setPath('platformSms.credits.packs', [
                ...packs,
                { units: 1000, prices: { NGN: 550000, USD: 600 } },
              ])
            }
          >
            Add a pack
          </Button>
        )}
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={(e) =>
            g.save(e, (v) => ({
              platformSms: {
                credits: { enabled: c.enabled !== false, packs, ...v.platformSms?.credits },
              },
            }))
          }
          loading={g.saving}
        >
          Save packs
        </Button>
      </CardFooter>
    </Card>
  );
}

// SMS through the platform's own Termii account (D-127).
function PlatformSms({ g, secrets }) {
  const p = g.values.platformSms ?? {};
  const [testing, setTesting] = useState(false);
  const ready = Boolean(secrets['messaging.platformSms.apiKey']?.set && p.senderId);
  const test = async () => {
    setTesting(true);
    try {
      const r = await api.post('/admin/messaging/platform-sms/test');
      if (!r.ok) toast.error('Termii refused the key', { description: r.error });
      else if (r.test) toast.success('Test mode is on: nothing is sent to real phones');
      else
        toast.success('Termii accepted the key', {
          description: r.senderStatus ? `Sender name ${p.senderId}: ${r.senderStatus}` : undefined,
        });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setTesting(false);
    }
  };
  const field = (path, label, hint, props = {}) => (
    <Field key={path} label={label} hint={hint} error={g.errors[path]}>
      {(a) => <Input {...a} {...g.bind(path, props)} />}
    </Field>
  );
  const toggle = (path, label, hint) => (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
      <span className="min-w-0 text-sm">
        <span className="block font-medium">{label}</span>
        <span className="block text-muted-foreground">{hint}</span>
      </span>
      <Switch
        label={label}
        checked={Boolean(get(g.values, path))}
        onChange={(v) => g.setPath(path, v)}
      />
    </div>
  );
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Send SMS through us</CardTitle>
          <CardDescription>
            Businesses connect SMS with one click: no Termii account and no API key. Their texts go
            out through your Termii account and count against the “SMS through us / mo” limit of
            their plan (Admin → Plans). When a plan has no SMS limit, the monthly cap below applies.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {p.enabled && !ready && !p.testMode && (
            <Alert variant="warning" title="Not offered to businesses yet">
              Save your Termii API key and an approved sender name, or turn on test mode.
            </Alert>
          )}
          {toggle(
            'platformSms.enabled',
            'Offer “Send SMS through us”',
            'Shows as the first SMS option when a business connects a channel.',
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {field(
              'platformSms.senderId',
              'Platform sender name',
              '3–11 letters or digits, approved on your Termii account. Used until a business’s own name is approved.',
            )}
            {field(
              'platformSms.monthlyCap',
              'SMS per business per month',
              'Only when the plan has no SMS limit. 0 = no cap.',
              { type: 'number' },
            )}
            <Field label="Route" hint="DND reaches numbers on Do-Not-Disturb (costs more)">
              {(a) => (
                <Select
                  {...a}
                  value={p.channel ?? 'generic'}
                  onChange={(e) => g.setPath('platformSms.channel', e.target.value)}
                >
                  <option value="generic">Generic</option>
                  <option value="dnd">DND (transactional)</option>
                </Select>
              )}
            </Field>
          </div>
          {toggle(
            'platformSms.allowOwnSender',
            'Let businesses request their own sender name',
            'We submit it to Termii for them; texts use it once Termii approves it (usually 1–3 working days).',
          )}
          {toggle(
            'platformSms.testMode',
            'Test mode',
            'Simulates Termii (nothing sent to real phones) so you can try the flow. Needs Demo Mode.',
          )}
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            onClick={test}
            loading={testing}
            disabled={!secrets['messaging.platformSms.apiKey']?.set && !p.testMode}
          >
            Test connection
          </Button>
          <Button
            onClick={(e) => g.save(e, (v) => ({ platformSms: v.platformSms }))}
            loading={g.saving}
          >
            Save
          </Button>
        </CardFooter>
      </Card>
      <SmsCreditPacks g={g} />
      <Card>
        <CardHeader>
          <CardTitle>Termii API key</CardTitle>
          <CardDescription>
            From your Termii dashboard → API settings. Encrypted, never shown again.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <SecretField
            secretKey="messaging.platformSms.apiKey"
            label="API key"
            status={secrets['messaging.platformSms.apiKey']}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Before you switch it on</CardTitle>
        </CardHeader>
        <CardContent>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
            <li>
              Create a Termii account for the platform and complete its business verification.
            </li>
            <li>Fund the Termii wallet: every business’s texts are paid from it.</li>
            <li>Request a sender name in Termii (Sender ID) and wait for approval.</li>
            <li>Save the API key and the sender name here, then “Test connection”.</li>
            <li>
              Set an SMS allowance on each plan (Admin → Plans), price it above your Termii cost.
            </li>
          </ol>
        </CardContent>
      </Card>
    </div>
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
          { value: 'gupshup', label: 'Gupshup partner' },
          { value: 'sms', label: 'SMS through us' },
          { value: 'providers', label: 'Providers' },
          { value: 'gateways', label: 'Gateways' },
          { value: 'fees', label: 'Fee rates' },
          { value: 'keywords', label: 'Opt-out' },
        ]}
      />
      {tab === 'meta' && <MetaSetup g={g} secrets={data.secrets} />}
      {tab === 'gupshup' && <GupshupPartner g={g} secrets={data.secrets} />}
      {tab === 'sms' && <PlatformSms g={g} secrets={data.secrets} />}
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
