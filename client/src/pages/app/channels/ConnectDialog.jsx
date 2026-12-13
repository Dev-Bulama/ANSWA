import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ChevronRight, FlaskConical, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { TYPES, PROVIDERS, providerAllowed } from './providers';
import { Snippet } from './common';
import PartnerConnect from './PartnerConnect';
import PlatformSmsConnect from './PlatformSmsConnect';

/** Load Meta's JS SDK once (CSP allows connect.facebook.net on the dashboard). */
export function loadFacebookSdk({ appId, sdkVersion }) {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: sdkVersion });
      resolve(window.FB);
    };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () =>
      reject(new Error('Couldn’t load Facebook. Check your connection or ad blocker.'));
    document.body.appendChild(s);
  });
}

/** WhatsApp Embedded Signup: popup returns a code; the session-info message carries the ids. */
function useEmbeddedSignup(cfg, onDone) {
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    let ids = null;
    const onMessage = (e) => {
      if (!/(^|\.)facebook\.com$/.test(new URL(e.origin).hostname)) return;
      try {
        const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (data?.type === 'WA_EMBEDDED_SIGNUP' && data.event?.startsWith('FINISH'))
          ids = data.data;
        if (data?.type === 'WA_EMBEDDED_SIGNUP' && data.event === 'CANCEL')
          ids = { cancelled: true };
      } catch {
        // other Facebook messages
      }
    };
    window.addEventListener('message', onMessage);
    try {
      const FB = await loadFacebookSdk(cfg);
      FB.login(
        (resp) => {
          window.removeEventListener('message', onMessage);
          const code = resp?.authResponse?.code;
          if (!code || !ids?.waba_id) {
            setBusy(false);
            if (!ids?.cancelled)
              toast.error('Signup wasn’t finished. Try again when you’re ready.');
            return;
          }
          onDone({ code, wabaId: ids.waba_id, phoneNumberId: ids.phone_number_id }).finally(() =>
            setBusy(false),
          );
        },
        {
          config_id: cfg.configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: { setup: {}, sessionInfoVersion: '3' },
        },
      );
    } catch (err) {
      window.removeEventListener('message', onMessage);
      setBusy(false);
      toast.error(err.message);
    }
  };
  return { start, busy };
}

export default function ConnectDialog({ open, onClose, initialType = null }) {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [type, setType] = useState(initialType);
  const [provider, setProvider] = useState(null);
  const [values, setValues] = useState({});
  const [botId, setBotId] = useState('');
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(null);
  const [pasteKey, setPasteKey] = useState(false);

  useEffect(() => {
    if (open) {
      setType(initialType);
      setProvider(null);
      setValues({});
      setErrors({});
      setDone(null);
      setPasteKey(false);
    }
  }, [open, initialType]);

  const options = useQuery({
    queryKey: ['messaging-options', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/messaging/options`),
    enabled: open,
  });
  const bots = useQuery({
    queryKey: ['bots', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bots`),
    enabled: open,
  });
  useEffect(() => {
    if (!botId && bots.data?.bots?.length) setBotId(bots.data.bots[0].id);
  }, [bots.data, botId]);

  const finish = (channel) => {
    qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
    const meta = PROVIDERS[`${channel.type}:${channel.provider}`];
    if (meta?.webhookHelp && channel.webhook?.url) setDone({ channel, help: meta.webhookHelp });
    else {
      toast.success(`${TYPES[channel.type].label} connected`);
      onClose();
      navigate(wsPath(workspace, `channels/m/${channel.id}`));
    }
  };

  const submit = async (body) => {
    setSaving(true);
    setErrors({});
    try {
      const r = await api.post(`/w/${workspace.id}/channels/connect`, {
        ...body,
        ...(botId ? { botId } : {}),
      });
      finish(r.channel);
    } catch (err) {
      const fields = Object.fromEntries(
        Object.entries(err.fields ?? {}).map(([k, v]) => [k.replace(/^credentials\./, ''), v]),
      );
      setErrors(fields);
      if (!Object.keys(fields).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const signup = useEmbeddedSignup(options.data?.embeddedSignup ?? {}, async (r) => {
    try {
      const res = await api.post(`/w/${workspace.id}/channels/whatsapp/embedded-signup`, {
        ...r,
        ...(botId ? { botId } : {}),
      });
      finish(res.channel);
    } catch (err) {
      toast.error(err.message);
    }
  });

  const meta = type && provider ? PROVIDERS[`${type}:${provider}`] : null;
  const opts = options.data;
  const recommended = type === 'whatsapp' ? opts?.recommended?.whatsapp : null;
  const available = type
    ? TYPES[type].providers
        .filter(
          (p) =>
            providerAllowed(opts, type, p) &&
            !(p === 'meta' && type === 'whatsapp' && !opts?.embeddedSignup) &&
            !(p === 'gupshup_partner' && !opts?.gupshupPartner),
        )
        // The admin's recommended option goes first.
        .sort((a, b) => (b === recommended) - (a === recommended))
    : [];
  const oneClick360 =
    type === 'whatsapp' && provider === 'dialog360' && opts?.dialog360 && !pasteKey;
  const back = () =>
    done ? null : provider ? setProvider(null) : initialType ? onClose() : setType(null);

  const title = done
    ? 'One more step'
    : !type
      ? 'Add a channel'
      : meta
        ? `${TYPES[type].label} · ${meta.name}`
        : `Connect ${TYPES[type].label}`;

  const credentials = () => {
    const c = {};
    for (const f of meta.fields ?? [])
      if (!f.top && values[f.name]) c[f.name] = values[f.name].trim();
    return c;
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={title}
      description={
        !type ? 'Customers will be able to reach your AI assistant there too.' : undefined
      }
      footer={
        done ? (
          <Button
            onClick={() => {
              onClose();
              navigate(wsPath(workspace, `channels/m/${done.channel.id}`));
            }}
          >
            Done
          </Button>
        ) : meta?.fields && !oneClick360 ? (
          <>
            <Button variant="outline" onClick={back}>
              Back
            </Button>
            <Button type="submit" form="connect-form" loading={saving}>
              Connect
            </Button>
          </>
        ) : null
      }
    >
      {done ? (
        <div className="space-y-3 text-sm">
          <Alert variant="success" title={`${done.channel.name} is connected`}>
            {done.channel.checkNote ? null : 'We checked your details with the provider.'}
          </Alert>
          {done.channel.checkNote && (
            <Alert variant="warning" title="Send a test message">
              {done.channel.checkNote}
            </Alert>
          )}
          <p>{done.help}</p>
          <Snippet code={done.channel.webhook.url} />
          {done.channel.webhook.verifyToken && (
            <>
              <p>Verify token:</p>
              <Snippet code={done.channel.webhook.verifyToken} />
            </>
          )}
          <p className="text-muted-foreground">You can find these again on the channel’s page.</p>
        </div>
      ) : !type ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(TYPES)
            .filter(
              ([t]) =>
                opts?.providers?.[t] &&
                (typeof opts.providers[t] !== 'object' ||
                  Object.values(opts.providers[t]).some(Boolean)),
            )
            .map(([t, info]) => (
              <button
                key={t}
                type="button"
                onClick={() => setType(t)}
                className="flex items-center gap-3 rounded-xl border border-border p-3 text-left hover:border-primary/50 hover:bg-muted"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{info.label}</span>
                  <span className="block text-xs text-muted-foreground">{info.blurb}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            ))}
        </div>
      ) : !provider ? (
        <div className="space-y-2">
          {available.map((p) => {
            const m = PROVIDERS[`${type}:${p}`];
            return (
              <button
                key={p}
                type="button"
                onClick={() => setProvider(p)}
                className="flex w-full items-center gap-3 rounded-xl border border-border p-3 text-left hover:border-primary/50 hover:bg-muted"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-medium">
                    {m.name}
                    {m.signup && (
                      <ShieldCheck className="size-4 text-success" aria-label="Official" />
                    )}
                    {p === recommended && <Badge variant="success">Recommended</Badge>}
                  </span>
                  <span className="block text-xs text-muted-foreground">{m.blurb}</span>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            );
          })}
          {opts?.demo && (
            <button
              type="button"
              onClick={() => submit({ provider: 'demo', type })}
              disabled={saving}
              className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border p-3 text-left hover:bg-muted disabled:opacity-60"
            >
              <FlaskConical className="size-5 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 font-medium">
                  Use a demo {type === 'telegram' ? 'bot' : 'number'}{' '}
                  <Badge variant="secondary">Demo Mode</Badge>
                </span>
                <span className="text-xs text-muted-foreground">
                  Try everything with simulated customers. Nothing is sent to real phones.
                </span>
              </span>
            </button>
          )}
          {!available.length && !opts?.demo && (
            <Alert variant="warning" title="Not available yet">
              The platform admin hasn’t enabled a {TYPES[type].label} provider.
            </Alert>
          )}
          {initialType == null && (
            <Button variant="ghost" size="sm" onClick={back}>
              <ArrowLeft className="size-4" /> All channels
            </Button>
          )}
        </div>
      ) : oneClick360 ? (
        <div className="space-y-4 text-sm">
          <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
            <li>We open 360dialog, an official WhatsApp partner.</li>
            <li>Sign up or log in, then connect your number with Facebook and allow API access.</li>
            <li>You come straight back here, connected. No keys to copy.</li>
          </ol>
          <BotPicker bots={bots.data?.bots} value={botId} onChange={setBotId} />
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                try {
                  localStorage.setItem(
                    'answa.d360.pending',
                    JSON.stringify({ ws: workspace.id, botId, at: Date.now() }),
                  );
                } catch {
                  // private mode: the callback page asks which workspace instead
                }
                window.location.assign(opts.dialog360.connectUrl);
              }}
            >
              Continue with 360dialog
            </Button>
            <Button variant="outline" onClick={back}>
              Back
            </Button>
          </div>
          <button
            type="button"
            className="text-xs text-muted-foreground underline"
            onClick={() => setPasteKey(true)}
          >
            I already have a 360dialog API key
          </button>
        </div>
      ) : meta.partner ? (
        <PartnerConnect
          test={Boolean(opts?.gupshupPartner?.test)}
          botId={botId}
          botPicker={<BotPicker bots={bots.data?.bots} value={botId} onChange={setBotId} />}
          onBack={back}
          onDone={(channel) => {
            qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
            toast.success(`WhatsApp is live on ${channel.address}`);
            onClose();
            navigate(wsPath(workspace, `channels/m/${channel.id}`));
          }}
        />
      ) : meta.platformSms ? (
        <PlatformSmsConnect
          option={opts?.platformSms}
          botId={botId}
          botPicker={<BotPicker bots={bots.data?.bots} value={botId} onChange={setBotId} />}
          onBack={back}
          onDone={(channel) => {
            qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
            toast.success('SMS is on');
            onClose();
            navigate(wsPath(workspace, `channels/m/${channel.id}`));
          }}
        />
      ) : meta.signup ? (
        <div className="space-y-4 text-sm">
          <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
            <li>Log in with the Facebook account that manages your business.</li>
            <li>
              Pick your business, then add or choose a WhatsApp number and verify it by SMS or call.
            </li>
            <li>We connect it and your assistant starts answering right away.</li>
          </ol>
          <BotPicker bots={bots.data?.bots} value={botId} onChange={setBotId} />
          <div className="flex flex-wrap gap-2">
            <Button onClick={signup.start} loading={signup.busy}>
              Continue with Facebook
            </Button>
            <Button variant="outline" onClick={back}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <form
          id="connect-form"
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const top = Object.fromEntries(
              (meta.fields ?? [])
                .filter((f) => f.top && values[f.name])
                .map((f) => [f.name, values[f.name].trim()]),
            );
            submit({ provider, type, credentials: credentials(), ...top });
          }}
        >
          <p className="text-sm text-muted-foreground">{meta.blurb}</p>
          {meta.steps && (
            <details open className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">
                How to get these (step by step)
              </summary>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
                {meta.steps.map(([text, href]) => (
                  <li key={text}>
                    {text}
                    {href && (
                      <>
                        {' '}
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary underline"
                        >
                          Open
                        </a>
                      </>
                    )}
                  </li>
                ))}
              </ol>
            </details>
          )}
          {meta.fields.map((f, i) => (
            <Field
              key={f.name}
              label={f.label}
              hint={f.hint}
              optional={f.optional}
              error={errors[f.name]}
            >
              {(a) => (
                <Input
                  {...a}
                  autoFocus={i === 0}
                  type={f.secret ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={f.placeholder}
                  value={values[f.name] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                />
              )}
            </Field>
          ))}
          <BotPicker bots={bots.data?.bots} value={botId} onChange={setBotId} />
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5" aria-hidden /> Keys are encrypted and never shown
            again.
          </p>
        </form>
      )}
    </Dialog>
  );
}

function BotPicker({ bots, value, onChange }) {
  if (!bots?.length) return null;
  return (
    <Field label="Assistant that answers" hint="You can change this later.">
      {(a) => (
        <Select
          {...a}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={cn('w-full')}
        >
          {bots.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
          <option value="">No assistant (people answer)</option>
        </Select>
      )}
    </Field>
  );
}
