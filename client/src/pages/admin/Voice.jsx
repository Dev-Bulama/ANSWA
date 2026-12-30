import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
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
import { Field, Input, Select, Switch } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';
import { SecretField, useGroup } from './Settings';
import { AiPhoneAdmin } from './AiPhoneAdmin';

const PROVIDERS = {
  telnyx: {
    name: 'Telnyx',
    tag: 'Recommended · global numbers',
    docs: 'https://portal.telnyx.com',
  },
  signals: {
    name: 'Signals (PressOne)',
    tag: 'Nigerian numbers',
    docs: 'https://console.signals.pressone.africa',
  },
  voicebip: {
    name: 'Voicebip',
    tag: 'Nigerian numbers · AI answers over a webhook · no call recording',
    docs: 'https://voicebip.ng',
  },
  twilio: { name: 'Twilio', tag: 'Global numbers', docs: 'https://console.twilio.com' },
};
const COUNTRIES = [
  ['NG', 'Nigeria'],
  ['US', 'United States'],
  ['CA', 'Canada'],
  ['GB', 'United Kingdom'],
  ['GH', 'Ghana'],
  ['KE', 'Kenya'],
  ['ZA', 'South Africa'],
  ['AE', 'United Arab Emirates'],
];

function TestButton({ provider, configured }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={!configured}
      loading={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const r = await api.post(`/admin/voice/providers/${provider}/test`);
          const bal = r?.balance ? ` · balance ${r.balance.currency} ${r.balance.amount}` : '';
          toast.success(
            `${PROVIDERS[provider].name} is connected${bal}` +
              (r?.secretCreated ? '. We created and saved a webhook signing secret.' : ''),
          );
        } catch (err) {
          toast.error(err.message);
        } finally {
          setBusy(false);
          qc.invalidateQueries({ queryKey: ['admin-voice-providers'] });
        }
      }}
    >
      Test connection
    </Button>
  );
}

/** Live-test helpers for Voicebip (D-129): webhook self-check and the latest requests. */
function VoicebipLive({ configured, recent }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-sm font-medium">Live test</p>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={!configured}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              setResult(await api.post('/admin/voice/voicebip/check'));
            } catch (err) {
              toast.error(err.message);
            } finally {
              setBusy(false);
              qc.invalidateQueries({ queryKey: ['admin-voice-providers'] });
            }
          }}
        >
          Check webhook
        </Button>
      </div>
      {result && (
        <Alert
          variant={result.ok && result.https ? 'success' : 'warning'}
          title={
            result.ok
              ? result.https
                ? `Webhook reachable and signed correctly (${result.ms} ms)`
                : 'Webhook works, but the address isn’t HTTPS'
              : 'Voicebip couldn’t reach the webhook'
          }
        >
          <span className="break-all">{result.url}</span>
          {result.error ? ` · ${result.error}` : ''}
        </Alert>
      )}
      <p className="text-xs text-muted-foreground">
        Then get a line for a test business, call it, and watch the requests below. Replies over
        2,000 ms feel like silence on the phone.
      </p>
      {recent?.length ? (
        <ul className="divide-y divide-border text-xs">
          {recent.slice(0, 8).map((r) => (
            <li key={`${r.at}-${r.event}`} className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 truncate font-mono">{r.event}</span>
              <Badge variant={r.status < 300 ? 'success' : 'danger'}>{r.status}</Badge>
              <span
                className={`shrink-0 tabular-nums ${r.ms > 2000 ? 'text-danger' : 'text-muted-foreground'}`}
              >
                {r.ms} ms
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No Voicebip requests since the app started.</p>
      )}
    </div>
  );
}

/** Platform-wide cost guards for AI phone calls (D-129). */
function CostGuards({ g }) {
  const num = (k) => ({
    value: g.values.costGuards?.[k] ?? '',
    onChange: (e) =>
      g.setPath(`costGuards.${k}`, e.target.value === '' ? 0 : Number(e.target.value)),
  });
  return (
    <Card className="min-w-0 lg:col-span-2">
      <CardHeader>
        <CardTitle>Call cost guards</CardTitle>
        <CardDescription>
          Every answered minute and every AI reply costs money. These apply to all AI phone lines.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Max call length (min)" hint="The AI wraps up politely. 0 = no limit.">
          {(a) => <Input {...a} type="number" min={0} max={120} {...num('maxCallMinutes')} />}
        </Field>
        <Field
          label="Calls per caller per hour"
          hint="More than this is dropped unanswered. 0 = off."
        >
          {(a) => (
            <Input {...a} type="number" min={0} max={100} {...num('callsPerCallerPerHour')} />
          )}
        </Field>
        <Field label="Max reply length (tokens)" hint="Short phone answers: cheaper and quicker.">
          {(a) => <Input {...a} type="number" min={60} max={1000} {...num('replyMaxTokens')} />}
        </Field>
        <Field label="Cheaper phone model (OpenAI)" optional hint="Empty = the bot’s own model.">
          {(a) => <Input {...a} {...g.bind('costGuards.voiceModel.openai')} autoComplete="off" />}
        </Field>
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={(e) => g.save(e, (x) => ({ costGuards: x.costGuards }))}
          loading={g.saving}
        >
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

function ProviderCard({ id, g, status, children, save }) {
  const p = PROVIDERS[id];
  const isDefault = g.values.defaultProvider === id;
  return (
    <Card className="min-w-0">
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="flex flex-wrap items-center gap-2">
            {p.name}
            {isDefault && <Badge>Default</Badge>}
            {status?.configured ? (
              <Badge variant="success">Connected</Badge>
            ) : (
              <Badge variant="secondary">Not set up</Badge>
            )}
          </CardTitle>
          <CardDescription>{p.tag}</CardDescription>
        </div>
        <a
          href={p.docs}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 text-sm text-primary hover:underline"
        >
          Open console
        </a>
      </CardHeader>
      <CardContent className="space-y-3">{children}</CardContent>
      <CardFooter className="flex-wrap justify-end gap-2">
        <TestButton provider={id} configured={status?.configured} />
        <Button onClick={save} loading={g.saving}>
          Save
        </Button>
      </CardFooter>
    </Card>
  );
}

function Routing({ g, status }) {
  const v = g.values;
  const rules = Object.entries(v.countryProviders ?? {}).filter(([, p]) => p && p !== 'default');
  const used = new Set(rules.map(([c]) => c));
  const [adding, setAdding] = useState('');
  const options = Object.entries(PROVIDERS).map(([k, p]) => (
    <option key={k} value={k}>
      {p.name}
      {status?.[k]?.configured ? '' : ' (not set up)'}
    </option>
  ));
  return (
    <Card className="min-w-0 lg:col-span-2">
      <CardHeader>
        <CardTitle>Which provider gives businesses their number</CardTitle>
        <CardDescription>
          Businesses just click “Get my AI phone line”: we pick the provider here and set everything
          up for them. Existing numbers keep their provider.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-2">
        <Field label="Default provider">
          {(a) => (
            <Select
              {...a}
              value={v.defaultProvider ?? 'telnyx'}
              onChange={(e) => g.setPath('defaultProvider', e.target.value)}
            >
              {options}
            </Select>
          )}
        </Field>
        <div className="min-w-0 space-y-2">
          <p className="text-sm font-medium">Country rules</p>
          {!rules.length && (
            <p className="text-sm text-muted-foreground">Every country uses the default.</p>
          )}
          {rules.map(([c, prov]) => (
            <div key={c} className="flex items-center gap-2">
              <span className="w-20 shrink-0 truncate text-sm sm:w-32">
                {COUNTRIES.find(([k]) => k === c)?.[1] ?? c}
              </span>
              <Select
                aria-label={`Provider for ${c}`}
                className="min-w-0 flex-1"
                value={prov}
                onChange={(e) => g.setPath(`countryProviders.${c}`, e.target.value)}
              >
                {options}
              </Select>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={`Remove rule for ${c}`}
                onClick={() => g.setPath(`countryProviders.${c}`, 'default')}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Select
              aria-label="Add a country rule"
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
            >
              <option value="">Add a country…</option>
              {COUNTRIES.filter(([k]) => !used.has(k)).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={!adding}
              onClick={() => {
                g.setPath(
                  `countryProviders.${adding}`,
                  adding === 'NG' ? 'signals' : (v.defaultProvider ?? 'telnyx'),
                );
                setAdding('');
              }}
            >
              Add
            </Button>
          </div>
        </div>
      </CardContent>
      <CardFooter className="justify-end">
        <Button
          onClick={(e) =>
            g.save(e, (x) => ({
              defaultProvider: x.defaultProvider,
              countryProviders: x.countryProviders,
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

function Body({ data }) {
  const g = useGroup('voice', data.settings.voice);
  const st = useQuery({
    queryKey: ['admin-voice-providers'],
    queryFn: () => api.get('/admin/voice/providers'),
  });
  const status = st.data?.providers;
  const origin = location.origin;
  const sec = (k) => data.secrets[k];
  const v = g.values;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {st.data?.demoMode === 'on' && (
        <Alert className="lg:col-span-2" title="Demo Mode is on">
          Businesses get fictional demo numbers until Demo Mode is turned off (DEMO_MODE in .env).
        </Alert>
      )}
      <Routing g={g} status={status} />
      <AiPhoneAdmin g={g} data={data} />
      <ProviderCard
        id="telnyx"
        g={g}
        data={data}
        status={status?.telnyx}
        save={(e) => g.save(e, (x) => ({ telnyx: x.telnyx }))}
      >
        <SecretField
          secretKey="voice.telnyx.apiKey"
          label="API key"
          status={sec('voice.telnyx.apiKey')}
          hint="Portal → Keys & Credentials → API Keys."
        />
        <Field
          label="Account ID"
          error={g.errors['telnyx.accountId']}
          hint="Portal → Account settings. Needed for transfers and call-backs."
        >
          {(a) => (
            <Input
              {...a}
              {...g.bind('telnyx.accountId')}
              placeholder="6a9a7976-…"
              autoComplete="off"
            />
          )}
        </Field>
        <Field
          label="Public key"
          error={g.errors['telnyx.publicKey']}
          hint="Portal → Keys & Credentials → Public Key. Verifies Telnyx’s webhooks."
        >
          {(a) => <Input {...a} {...g.bind('telnyx.publicKey')} autoComplete="off" />}
        </Field>
      </ProviderCard>
      <ProviderCard
        id="signals"
        g={g}
        data={data}
        status={status?.signals}
        save={(e) => g.save(e, (x) => ({ signals: x.signals }))}
      >
        <SecretField
          secretKey="voice.signals.apiKey"
          label="API key"
          status={sec('voice.signals.apiKey')}
          hint="Console → Develop → API keys (starts sk_live_ with two underscores)."
        />
        <Field
          label="Voice Account SID"
          error={g.errors['signals.accountSid']}
          hint="Console → Developers → Voice Account."
        >
          {(a) => (
            <Input {...a} {...g.bind('signals.accountSid')} placeholder="AC…" autoComplete="off" />
          )}
        </Field>
        <SecretField
          secretKey="voice.signals.authToken"
          label="Voice auth token"
          status={sec('voice.signals.authToken')}
          hint="Same page, “Show”. Also verifies Signals’ webhooks."
        />
        <Field
          label="Project ID"
          optional
          error={g.errors['signals.projectId']}
          hint="Only if your Signals organization has several projects."
        >
          {(a) => (
            <Input {...a} {...g.bind('signals.projectId')} placeholder="prj_…" autoComplete="off" />
          )}
        </Field>
      </ProviderCard>
      <ProviderCard
        id="voicebip"
        g={g}
        data={data}
        status={status?.voicebip}
        save={(e) => g.save(e, (x) => ({ voicebip: x.voicebip }))}
      >
        <SecretField
          secretKey="voice.voicebip.apiKey"
          label="API key"
          status={sec('voice.voicebip.apiKey')}
          hint="Voicebip dashboard → API keys."
        />
        <SecretField
          secretKey="voice.voicebip.signingSecret"
          label="Webhook signing secret"
          status={sec('voice.voicebip.signingSecret')}
          hint="Leave empty: Test connection creates one and saves it here."
        />
        <Field label="Number type" hint="Landline-style (geo) numbers or mobile virtual numbers.">
          {(a) => (
            <Select {...a} {...g.bind('voicebip.numberType')}>
              <option value="geo_did">Geographic (+234 landline)</option>
              <option value="mobile_virtual">Mobile virtual</option>
            </Select>
          )}
        </Field>
        <Field
          label="AI model (optional)"
          hint="Leave empty. Only if Voicebip says “unsupported model” for byom: the model id Voicebip support gives you."
        >
          {(a) => <Input {...a} placeholder="Automatic" {...g.bind('voicebip.aiModel')} />}
        </Field>
        <div className="flex items-center justify-between gap-4">
          <span className="min-w-0 text-sm">
            Businesses can use their own Voicebip account (their key, their bill, no plan limits)
          </span>
          <Switch
            label="Allow businesses to use their own Voicebip account"
            checked={g.values.voicebip?.allowOwnAccount !== false}
            onChange={(x) => g.setPath('voicebip.allowOwnAccount', x)}
          />
        </div>
        <VoicebipLive configured={status?.voicebip?.configured} recent={st.data?.voicebipRecent} />
      </ProviderCard>
      <ProviderCard
        id="twilio"
        g={g}
        data={data}
        status={status?.twilio}
        save={(e) => g.save(e, (x) => ({ twilio: x.twilio }))}
      >
        <Field label="Account SID" error={g.errors['twilio.accountSid']}>
          {(a) => (
            <Input {...a} {...g.bind('twilio.accountSid')} placeholder="AC…" autoComplete="off" />
          )}
        </Field>
        <SecretField
          secretKey="voice.twilio.authToken"
          label="Auth token"
          status={sec('voice.twilio.authToken')}
          hint="Also verifies Twilio’s webhooks."
        />
      </ProviderCard>
      <CostGuards g={g} />
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Webhooks</CardTitle>
          <CardDescription>
            Set automatically on every number we create. Nothing to paste.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>
            Calls: <code className="break-all">{origin}/voice/incoming/…</code>
          </p>
          <p>
            Status: <code className="break-all">{origin}/voice/number-status/…</code>
          </p>
          <p className="text-muted-foreground">Providers need to reach this address over HTTPS.</p>
        </CardContent>
      </Card>

      <Card className="min-w-0 lg:col-span-2">
        <CardHeader>
          <CardTitle>Natural real-time voice</CardTitle>
          <CardDescription>
            Calls stream through the voice gateway to a realtime speech model (uses the workspace’s
            OpenAI key, or the platform key within plan limits). Without it, calls use the speech
            menu.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          {st.data?.gateway && (
            <div className="md:col-span-2">
              {st.data.gateway.mode === 'off' ? (
                <Alert variant="warning" title="Real-time voice is off on this server">
                  Calls are answered by the AI speech menu (it listens, answers and books, but turn
                  by turn). For natural real-time conversations set{' '}
                  <code>VOICE_GATEWAY_MODE=embedded</code> in hPanel → Node.js → Environment
                  variables and restart the app (your host must allow WebSockets), or run the
                  external gateway below and use <code>external</code>.
                </Alert>
              ) : st.data.gateway.url ? (
                <Alert variant="success" title="Real-time voice is available">
                  Calls stream to <code className="break-all">{st.data.gateway.url}</code>.
                  Businesses need an OpenAI key (their own, or the platform key within their plan).
                </Alert>
              ) : (
                <Alert variant="warning" title="External gateway URL missing">
                  VOICE_GATEWAY_MODE is <code>external</code>: add the gateway URL below.
                </Alert>
              )}
            </div>
          )}
          <div className="min-w-0 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm">Real-time voice enabled</span>
              <Switch
                label="Real-time voice enabled"
                checked={Boolean(v.realtime?.enabled)}
                onChange={(x) => g.setPath('realtime.enabled', x)}
              />
            </div>
            <Field label="Realtime API URL" error={g.errors['realtime.url']}>
              {(a) => <Input {...a} {...g.bind('realtime.url')} />}
            </Field>
            <Field
              label="Model"
              hint="Check the provider’s docs for the current realtime model name."
            >
              {(a) => <Input {...a} {...g.bind('realtime.model')} />}
            </Field>
            <Field label="Transcription model">
              {(a) => <Input {...a} {...g.bind('realtime.transcribeModel')} />}
            </Field>
            <Field label="Cost per minute (USD, for metering)">
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  step="0.01"
                  {...g.bind('realtime.usdPerMinute', { type: 'number' })}
                />
              )}
            </Field>
          </div>
          <div className="min-w-0 space-y-3">
            <Field
              label="External gateway URL"
              optional
              error={g.errors.gatewayUrl}
              hint="Leave empty when the gateway runs inside this app (VOICE_GATEWAY_MODE=embedded)."
            >
              {(a) => (
                <Input {...a} {...g.bind('gatewayUrl')} placeholder="wss://voice.example.com" />
              )}
            </Field>
            <p className="text-sm text-muted-foreground">
              Gateway mode:{' '}
              <b>
                {{
                  embedded: 'embedded in this app',
                  external: 'external service',
                  off: 'off (speech menu only)',
                }[data.voiceGateway] ?? 'unknown'}
              </b>
            </p>
            <p className="text-sm">Run it separately (any host with WebSockets):</p>
            <Snippet
              code={`cd services/voice-gateway && npm install\nAPP_URL=${origin} PORT=8080 npm start`}
            />
          </div>
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            onClick={(e) => g.save(e, (x) => ({ realtime: x.realtime, gatewayUrl: x.gatewayUrl }))}
            loading={g.saving}
          >
            Save
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

export default function AdminVoice() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => api.get('/admin/settings'),
  });
  return (
    <div>
      <PageHeader
        title="Voice"
        description="Phone providers for businesses’ AI phone lines, and the receptionist’s voice engine."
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
