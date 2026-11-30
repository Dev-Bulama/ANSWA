import { useQuery } from '@tanstack/react-query';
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
import { Field, Input, Switch } from '@/components/ui/form';
import { Alert, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';
import { SecretField, useGroup } from './Settings';

const TYPES = [
  ['local', 'Local'],
  ['toll_free', 'Toll-free'],
  ['mobile', 'Mobile'],
];

function Body({ data }) {
  const g = useGroup('voice', data.settings.voice);
  const v = g.values;
  const markup = Number(v.pricing?.markupPercent ?? 0);
  const sell = (c) => Math.ceil((c * (1 + markup / 100)) / 5) * 5;
  const origin = location.origin;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Twilio account</CardTitle>
          <CardDescription>
            The platform buys numbers and places calls with one Twilio account; businesses never
            need their own.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Field label="Account SID" error={g.errors['twilio.accountSid']}>
            {(a) => (
              <Input {...a} {...g.bind('twilio.accountSid')} placeholder="AC…" autoComplete="off" />
            )}
          </Field>
          <SecretField
            secretKey="voice.twilio.authToken"
            label="Auth token"
            status={data.secrets['voice.twilio.authToken']}
            hint="Also used to verify Twilio’s webhook signatures."
          />
          <Field label="API base URL">
            {(a) => <Input {...a} {...g.bind('twilio.apiBase')} />}
          </Field>
          <Alert title="Webhooks are set automatically">
            Each number is configured with its own voice and SMS URLs when it’s bought. Status
            callbacks go to <code className="break-all">{origin}/voice/number-status/…</code>
          </Alert>
        </CardContent>
        <CardFooter className="justify-end">
          <Button onClick={(e) => g.save(e, (x) => ({ twilio: x.twilio }))} loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </Card>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Number pricing</CardTitle>
          <CardDescription>
            What a number costs you (US cents/month) and the markup businesses pay.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Field label="Markup %">
            {(a) => (
              <Input
                {...a}
                type="number"
                min={0}
                max={500}
                {...g.bind('pricing.markupPercent', { type: 'number' })}
              />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            {TYPES.map(([k, l]) => (
              <Field
                key={k}
                label={`${l} cost`}
                hint={`Sells at US$${(sell(Number(v.pricing?.numberCost?.[k] ?? 0)) / 100).toFixed(2)}`}
              >
                {(a) => (
                  <Input
                    {...a}
                    type="number"
                    min={0}
                    {...g.bind(`pricing.numberCost.${k}`, { type: 'number' })}
                  />
                )}
              </Field>
            ))}
          </div>
          <Field label="Default country for number search">
            {(a) => <Input {...a} maxLength={2} {...g.bind('defaultCountry')} />}
          </Field>
        </CardContent>
        <CardFooter className="justify-end">
          <Button
            onClick={(e) =>
              g.save(e, (x) => ({ pricing: x.pricing, defaultCountry: x.defaultCountry }))
            }
            loading={g.saving}
          >
            Save
          </Button>
        </CardFooter>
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
        description="Phone numbers, call pricing and the AI receptionist’s voice engine."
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
