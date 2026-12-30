import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  Monitor,
  Smartphone,
} from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { cn, formatDate, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Table, THead, TBody, TR, TH, TD } from '@/components/ui/table';
import { Snippet, CopyButton } from './common';
import { GUIDES } from './guides';

const SWATCHES = ['#0f766e', '#4f46e5', '#2563eb', '#16a34a', '#ea580c', '#db2777', '#111827'];
const DAYS = [
  ['mon', 'Monday'],
  ['tue', 'Tuesday'],
  ['wed', 'Wednesday'],
  ['thu', 'Thursday'],
  ['fri', 'Friday'],
  ['sat', 'Saturday'],
  ['sun', 'Sunday'],
];
const LANGS = [
  ['auto', 'Match the visitor’s browser'],
  ['en', 'English'],
  ['pcm', 'Nigerian Pidgin'],
  ['yo', 'Yoruba'],
  ['ha', 'Hausa'],
  ['ig', 'Igbo'],
  ['fr', 'French'],
  ['es', 'Spanish'],
];

function Row({ title, hint, children }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Segmented({ value, onChange, options, label }) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-lg border border-border p-0.5"
    >
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm font-medium',
            value === v
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

function Locked({ children }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Lock className="size-3" aria-hidden /> {children}
    </span>
  );
}

function Preview({ botKey, config, botName, popupPreview }) {
  const ref = useRef(null);
  const [ready, setReady] = useState(0);
  const [device, setDevice] = useState('desktop');
  useEffect(() => {
    const onMsg = (e) => {
      if (e.origin === location.origin && e.data?.type === 'widget:ready') setReady((n) => n + 1);
    };
    addEventListener('message', onMsg);
    return () => removeEventListener('message', onMsg);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => {
      ref.current?.contentWindow?.postMessage(
        {
          type: 'widget:config',
          config: {
            ...config,
            name: config.title || botName,
            whatsappNumber: (config.whatsappNumber || '').replace(/\D/g, ''),
          },
        },
        location.origin,
      );
    }, 120);
    return () => clearTimeout(t);
  }, [config, ready, botName]);
  useEffect(() => {
    if (!ready || !popupPreview) return;
    ref.current?.contentWindow?.postMessage(
      { type: 'widget:popup', popup: popupPreview.popup },
      location.origin,
    );
  }, [popupPreview, ready]);
  return (
    <div className="lg:sticky lg:top-4">
      <div className="mb-2 flex items-center justify-between">
        <p className="text-sm font-medium">Live preview</p>
        <Segmented
          label="Preview size"
          value={device}
          onChange={setDevice}
          options={[
            ['desktop', <Monitor key="d" className="size-4" aria-label="Desktop" />],
            ['mobile', <Smartphone key="m" className="size-4" aria-label="Phone" />],
          ]}
        />
      </div>
      <div
        className={cn(
          'mx-auto overflow-hidden rounded-xl border border-border bg-card shadow-sm',
          device === 'mobile' ? 'max-w-[390px]' : 'w-full',
        )}
      >
        <iframe
          ref={ref}
          title="Widget preview"
          src={`/demo-site?bot=${botKey}&preview=1`}
          className="block h-[640px] w-full"
        />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        The preview chats with your real assistant. Changes show here instantly and go live when you
        save.
      </p>
    </div>
  );
}

const POPUP_IDEAS = [
  {
    label: 'Help on the pricing page',
    popup: {
      message: 'Questions about our prices? I can help you pick the right option.',
      trigger: 'time',
      delaySec: 20,
      pages: '/pricing',
    },
  },
  {
    label: 'Before they leave',
    popup: {
      message: 'Before you go: can I answer anything for you? It only takes a minute.',
      trigger: 'exit',
      pages: '',
    },
  },
  {
    label: 'Reading a long page',
    popup: {
      message: 'Finding what you need? Ask me anything about this page.',
      trigger: 'scroll',
      scrollPct: 60,
      pages: '',
    },
  },
];

const newPopupId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function Popups({ c, set, errors, stats, onPreview }) {
  const list = c.popups ?? [];
  const update = (i, patch) =>
    set({ popups: list.map((p, j) => (j === i ? { ...p, ...patch } : p)) });
  const add = (base = {}) =>
    set({
      popups: [
        ...list,
        {
          id: newPopupId(),
          enabled: true,
          message: '',
          trigger: 'time',
          delaySec: 10,
          scrollPct: 50,
          pages: '',
          repeat: 'visit',
          ...base,
        },
      ],
    });
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        A popup is a short message that appears beside the chat button when a visitor does
        something: stays a while, scrolls down, or is about to leave. A click opens the chat with
        your message, so starting a conversation takes one tap.
      </p>
      {list.length === 0 && (
        <div className="rounded-lg border border-dashed border-border p-4">
          <p className="mb-3 text-sm font-medium">Start from an idea</p>
          <div className="flex flex-wrap gap-2">
            {POPUP_IDEAS.map((idea) => (
              <Button key={idea.label} variant="outline" size="sm" onClick={() => add(idea.popup)}>
                {idea.label}
              </Button>
            ))}
          </div>
        </div>
      )}
      {list.map((p, i) => {
        const st = stats?.[p.id];
        const err = (k) => errors[`popups.${i}.${k}`];
        return (
          <Card key={p.id} className="min-w-0">
            <CardContent className="space-y-4 pt-5">
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate text-sm font-medium">Popup {i + 1}</p>
                <div className="flex shrink-0 items-center gap-2">
                  <Switch
                    label="Popup on"
                    checked={p.enabled !== false}
                    onChange={(v) => update(i, { enabled: v })}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!p.message.trim()}
                    onClick={() => onPreview(p)}
                  >
                    Preview
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => set({ popups: list.filter((_, j) => j !== i) })}
                  >
                    Remove
                  </Button>
                </div>
              </div>
              <Field label="Message" hint="Up to 200 characters." error={err('message')}>
                {(a) => (
                  <Textarea
                    {...a}
                    rows={2}
                    maxLength={200}
                    value={p.message}
                    placeholder="Need help choosing? I can answer any question in seconds."
                    onChange={(e) => update(i, { message: e.target.value })}
                  />
                )}
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Show it">
                  {(a) => (
                    <Select
                      {...a}
                      value={p.trigger}
                      onChange={(e) => update(i, { trigger: e.target.value })}
                    >
                      <option value="time">After some time on the page</option>
                      <option value="scroll">After scrolling down</option>
                      <option value="exit">When they’re about to leave (computers)</option>
                    </Select>
                  )}
                </Field>
                {p.trigger === 'time' && (
                  <Field label="Seconds on the page" error={err('delaySec')}>
                    {(a) => (
                      <Input
                        {...a}
                        type="number"
                        min={0}
                        max={600}
                        value={p.delaySec}
                        onChange={(e) =>
                          update(i, {
                            delaySec: Math.max(0, Math.min(600, Number(e.target.value) || 0)),
                          })
                        }
                      />
                    )}
                  </Field>
                )}
                {p.trigger === 'scroll' && (
                  <Field label="How far down (%)" error={err('scrollPct')}>
                    {(a) => (
                      <Input
                        {...a}
                        type="number"
                        min={10}
                        max={100}
                        value={p.scrollPct}
                        onChange={(e) =>
                          update(i, {
                            scrollPct: Math.max(10, Math.min(100, Number(e.target.value) || 50)),
                          })
                        }
                      />
                    )}
                  </Field>
                )}
                <Field
                  label="Only on pages containing"
                  optional
                  hint="e.g. /pricing, /shop. Leave empty for every page."
                  error={err('pages')}
                >
                  {(a) => (
                    <Input
                      {...a}
                      value={p.pages}
                      maxLength={300}
                      placeholder="/pricing, /shop"
                      onChange={(e) => update(i, { pages: e.target.value })}
                    />
                  )}
                </Field>
                <Field label="How often">
                  {(a) => (
                    <Select
                      {...a}
                      value={p.repeat}
                      onChange={(e) => update(i, { repeat: e.target.value })}
                    >
                      <option value="visit">Once per visit</option>
                      <option value="once">Only once per visitor</option>
                    </Select>
                  )}
                </Field>
              </div>
              <p className="text-xs text-muted-foreground">
                Last 30 days: {st?.shown ?? 0} shown · {st?.clicked ?? 0} clicked · {st?.chats ?? 0}{' '}
                chats started
              </p>
            </CardContent>
          </Card>
        );
      })}
      {list.length > 0 && list.length < 5 && (
        <Button variant="outline" onClick={() => add()}>
          Add a popup
        </Button>
      )}
      <p className="text-xs text-muted-foreground">
        Only one popup shows per page view, never while the chat is open, and never to someone
        already chatting. Up to 5 popups.
      </p>
    </div>
  );
}

/** The assistant's photo: upload one (squared and shrunk on our side) or paste a link. */
function AssistantPhoto({ c, set, errors, onPhoto }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [showUrl, setShowUrl] = useState(
    Boolean(c.avatarUrl && !c.avatarUrl.startsWith('/files/')),
  );
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Assistant photo</p>
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-full bg-muted text-sm font-semibold text-muted-foreground">
          {c.avatarUrl ? (
            <img src={c.avatarUrl} alt="Assistant photo" className="size-full object-cover" />
          ) : (
            'AI'
          )}
        </span>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={busy}
            onClick={() => ref.current?.click()}
          >
            {c.avatarUrl ? 'Change photo' : 'Upload photo'}
          </Button>
          {c.avatarUrl && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => run(() => onPhoto(null))}
            >
              Remove
            </Button>
          )}
          {!showUrl && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setShowUrl(true)}>
              Use a link instead
            </Button>
          )}
        </div>
        <input
          ref={ref}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="sr-only"
          aria-label="Assistant photo file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) run(() => onPhoto(f));
          }}
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Shown at the top of the chat (and on the chat button if you pick “Avatar image”). When a
        teammate takes over, customers see that person’s photo instead: set it in Settings → Team.
      </p>
      {showUrl && (
        <Field
          label="Photo link"
          optional
          hint="A square image starting with https://"
          error={errors.avatarUrl}
        >
          {(a) => (
            <Input
              {...a}
              type="url"
              value={c.avatarUrl}
              placeholder="https://…"
              onChange={(e) => set({ avatarUrl: e.target.value })}
            />
          )}
        </Field>
      )}
    </div>
  );
}

function Appearance({ c, set, gates, errors, onPhoto }) {
  return (
    <div className="space-y-5">
      <Field label="Brand colour" error={errors.color}>
        {(a) => (
          <div className="flex flex-wrap items-center gap-2">
            {SWATCHES.map((s) => (
              <button
                key={s}
                type="button"
                aria-label={`Use ${s}`}
                onClick={() => set({ color: s })}
                className={cn(
                  'size-8 rounded-full border-2',
                  c.color === s ? 'border-foreground' : 'border-transparent',
                )}
                style={{ background: s }}
              />
            ))}
            <input
              type="color"
              aria-label="Pick a custom colour"
              value={c.color}
              onChange={(e) => set({ color: e.target.value })}
              className="size-8 cursor-pointer rounded-full border border-border bg-card p-0"
            />
            <Input
              {...a}
              value={c.color}
              onChange={(e) => set({ color: e.target.value })}
              className="w-28 font-mono"
            />
          </div>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Position">
          <Segmented
            label="Position"
            value={c.position}
            onChange={(v) => set({ position: v })}
            options={[
              ['left', 'Left'],
              ['right', 'Right'],
            ]}
          />
        </Field>
        <Field label="Theme">
          <Segmented
            label="Theme"
            value={c.theme}
            onChange={(v) => set({ theme: v })}
            options={[
              ['light', 'Light'],
              ['dark', 'Dark'],
              ['auto', 'Auto'],
            ]}
          />
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Header title"
          hint="Leave empty to use the assistant’s name"
          error={errors.title}
        >
          {(a) => (
            <Input
              {...a}
              value={c.title}
              maxLength={60}
              onChange={(e) => set({ title: e.target.value })}
            />
          )}
        </Field>
        <Field label="Subtitle" error={errors.subtitle}>
          {(a) => (
            <Input
              {...a}
              value={c.subtitle}
              maxLength={120}
              onChange={(e) => set({ subtitle: e.target.value })}
            />
          )}
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Launcher icon">
          {(a) => (
            <Select
              {...a}
              value={c.launcherIcon}
              onChange={(e) => set({ launcherIcon: e.target.value })}
            >
              <option value="chat">Speech bubble</option>
              <option value="help">Question mark</option>
              <option value="sparkle">Sparkle</option>
              <option value="avatar">Avatar image</option>
            </Select>
          )}
        </Field>
        <Field
          label="Launcher label"
          optional
          hint="Shown next to the icon, e.g. “Chat with us”"
          error={errors.launcherText}
        >
          {(a) => (
            <Input
              {...a}
              value={c.launcherText}
              maxLength={40}
              onChange={(e) => set({ launcherText: e.target.value })}
            />
          )}
        </Field>
      </div>
      <AssistantPhoto c={c} set={set} errors={errors} onPhoto={onPhoto} />
      <Field label={`Corner roundness (${c.radius}px)`}>
        {(a) => (
          <input
            {...a}
            type="range"
            min={0}
            max={28}
            value={c.radius}
            onChange={(e) => set({ radius: Number(e.target.value) })}
            className="w-full accent-[var(--color-primary)]"
          />
        )}
      </Field>
      <div className="divide-y divide-border rounded-lg border border-border px-4">
        <Row
          title="Remove “Powered by” badge"
          hint={
            gates.canRemoveBranding ? (
              'Hide our badge under the chat.'
            ) : (
              <Locked>Available on paid plans</Locked>
            )
          }
        >
          <Switch
            label="Remove badge"
            checked={c.removeBranding}
            disabled={!gates.canRemoveBranding}
            onChange={(v) => set({ removeBranding: v })}
          />
        </Row>
      </div>
      <Field
        label="Custom CSS"
        optional
        error={errors.customCss}
        hint={
          gates.canCustomCss
            ? 'Applied inside the widget. Classes: .launch, .panel, .head, .m.bot, .m.visitor, .comp'
            : 'Available on the Pro plan'
        }
      >
        {(a) => (
          <Textarea
            {...a}
            rows={4}
            disabled={!gates.canCustomCss}
            value={c.customCss}
            className="font-mono text-xs"
            placeholder=".head { font-weight: 700 }"
            onChange={(e) => set({ customCss: e.target.value })}
          />
        )}
      </Field>
    </div>
  );
}

function Behaviour({ c, set, errors, timezone }) {
  const bh = c.businessHours;
  const setBh = (patch) => set({ businessHours: { ...bh, ...patch } });
  const setDay = (d, val) => setBh({ days: { ...bh.days, [d]: val } });
  return (
    <div className="space-y-5">
      <Field
        label="Quick replies"
        hint="Buttons shown before the visitor’s first message. One per line, up to 6."
        error={errors.quickReplies}
      >
        {(a) => (
          <Textarea
            {...a}
            rows={4}
            value={c.quickReplies.join('\n')}
            placeholder={'What are your opening hours?\nDo you deliver?'}
            onChange={(e) =>
              set({
                quickReplies: e.target.value
                  .split('\n')
                  .map((s) => s.slice(0, 60))
                  .slice(0, 6),
              })
            }
            onBlur={() =>
              set({ quickReplies: c.quickReplies.map((s) => s.trim()).filter(Boolean) })
            }
          />
        )}
      </Field>
      <div className="divide-y divide-border rounded-lg border border-border px-4">
        <Row title="Open automatically" hint="Pop the chat open for new visitors on desktop.">
          <Switch
            label="Open automatically"
            checked={c.openOnLoad}
            onChange={(v) => set({ openOnLoad: v })}
          />
        </Row>
        {c.openOnLoad && (
          <Row title="Delay before opening" hint="Seconds after the page loads.">
            <Input
              type="number"
              min={0}
              max={120}
              value={c.openDelaySec}
              onChange={(e) =>
                set({ openDelaySec: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })
              }
              className="w-24"
              aria-label="Delay in seconds"
            />
          </Row>
        )}
        <Row title="Ask for contact details first" hint="Show a short form before the chat starts.">
          <Switch
            label="Pre-chat form"
            checked={c.preChat.enabled}
            onChange={(v) => set({ preChat: { ...c.preChat, enabled: v } })}
          />
        </Row>
        {c.preChat.enabled && (
          <div className="flex flex-wrap gap-x-5 gap-y-2 py-3 text-sm">
            {[
              ['name', 'Name'],
              ['email', 'Email'],
              ['phone', 'Phone'],
              ['required', 'Make them required'],
            ].map(([k, l]) => (
              <label key={k} className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-primary)]"
                  checked={c.preChat[k]}
                  onChange={(e) => set({ preChat: { ...c.preChat, [k]: e.target.checked } })}
                />
                {l}
              </label>
            ))}
            <label className="flex w-full flex-col gap-1">
              <span>Message after they send their details</span>
              <input
                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                maxLength={300}
                value={c.preChat.thanks ?? ''}
                placeholder="Leave empty to send no message"
                onChange={(e) => set({ preChat: { ...c.preChat, thanks: e.target.value } })}
              />
              <span className="text-xs text-muted-foreground">
                {'{name}'} becomes the visitor’s first name.
              </span>
            </label>
          </div>
        )}
        <Row title="File & photo uploads" hint="Images and PDFs up to 10 MB.">
          <Switch
            label="Uploads"
            checked={c.allowUploads}
            onChange={(v) => set({ allowUploads: v })}
          />
        </Row>
        <Row title="Voice notes" hint="Visitors can speak instead of typing.">
          <Switch
            label="Voice notes"
            checked={c.allowVoice}
            onChange={(v) => set({ allowVoice: v })}
          />
        </Row>
        <Row
          title="Reply with a voice note"
          hint="The assistant speaks its answer as a voice note, with the words written underneath. Also used on WhatsApp numbers that use this assistant."
        >
          <Select
            aria-label="Reply with a voice note"
            className="w-56"
            value={c.voiceReplies ?? 'voice'}
            onChange={(e) => set({ voiceReplies: e.target.value })}
          >
            <option value="voice">When they send one</option>
            <option value="always">Always</option>
            <option value="off">Never (text only)</option>
          </Select>
        </Row>
        <Row title="“Talk to a person” button">
          <Switch
            label="Talk to a person"
            checked={c.showHuman}
            onChange={(v) => set({ showHuman: v })}
          />
        </Row>
        <Row title="Email transcript">
          <Switch
            label="Email transcript"
            checked={c.emailTranscript}
            onChange={(v) => set({ emailTranscript: v })}
          />
        </Row>
        <Row title="Ratings" hint="Visitors can rate the chat from 1 to 5 stars.">
          <Switch label="Rating" checked={c.rating} onChange={(v) => set({ rating: v })} />
        </Row>
        {c.rating && (
          <Row
            title="Ask when the chat ends"
            hint="Shows “How did we do?” in the chat once it’s closed or the visitor goes quiet. Low ratings alert you."
          >
            <Switch
              label="Ask when the chat ends"
              checked={c.ratingAuto}
              onChange={(v) => set({ ratingAuto: v })}
            />
          </Row>
        )}
        <Row title="Notification sound">
          <Switch label="Sound" checked={c.sound} onChange={(v) => set({ sound: v })} />
        </Row>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="WhatsApp number"
          optional
          hint="Adds “Continue on WhatsApp”"
          error={errors.whatsappNumber}
        >
          {(a) => (
            <Input
              {...a}
              type="tel"
              value={c.whatsappNumber}
              placeholder="+234 803 000 0000"
              onChange={(e) => set({ whatsappNumber: e.target.value })}
            />
          )}
        </Field>
        <Field
          label="Phone number"
          optional
          hint="Adds a click-to-call button"
          error={errors.phoneNumber}
        >
          {(a) => (
            <Input
              {...a}
              type="tel"
              value={c.phoneNumber}
              placeholder="+234 1 000 0000"
              onChange={(e) => set({ phoneNumber: e.target.value })}
            />
          )}
        </Field>
      </div>
      <Field
        label="Widget language"
        hint="Buttons and labels. Your assistant always replies in the visitor’s language."
      >
        {(a) => (
          <Select {...a} value={c.language} onChange={(e) => set({ language: e.target.value })}>
            {LANGS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Card>
        <CardHeader className="flex-row items-center justify-between gap-4">
          <div>
            <CardTitle as="h3" className="text-base">
              Business hours
            </CardTitle>
            <CardDescription>
              Outside these hours the widget shows your away message and your team gets the
              conversation in the morning.
            </CardDescription>
          </div>
          <Switch
            label="Use business hours"
            checked={bh.enabled}
            onChange={(v) => setBh({ enabled: v })}
          />
        </CardHeader>
        {bh.enabled && (
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">Times are in {bh.timezone || timezone}.</p>
            {DAYS.map(([d, label]) => {
              const slot = bh.days[d]?.[0];
              return (
                <div key={d} className="flex flex-wrap items-center gap-3 text-sm">
                  <label className="inline-flex w-32 items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--color-primary)]"
                      checked={Boolean(slot)}
                      onChange={(e) => setDay(d, e.target.checked ? [['09:00', '17:00']] : [])}
                    />
                    {label}
                  </label>
                  {slot ? (
                    <span className="inline-flex items-center gap-2">
                      <Input
                        type="time"
                        aria-label={`${label} opens`}
                        value={slot[0]}
                        onChange={(e) => setDay(d, [[e.target.value, slot[1]]])}
                        className="w-28"
                      />
                      to
                      <Input
                        type="time"
                        aria-label={`${label} closes`}
                        value={slot[1]}
                        onChange={(e) => setDay(d, [[slot[0], e.target.value]])}
                        className="w-28"
                      />
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Closed</span>
                  )}
                </div>
              );
            })}
            <Field label="Away message" error={errors['businessHours.offlineMessage']}>
              {(a) => (
                <Textarea
                  {...a}
                  rows={2}
                  maxLength={300}
                  value={bh.offlineMessage}
                  onChange={(e) => setBh({ offlineMessage: e.target.value })}
                />
              )}
            </Field>
          </CardContent>
        )}
      </Card>
    </div>
  );
}

function Install({ data, c, set, errors }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const { embed, installs } = data;
  const [guide, setGuide] = useState('html');
  const [url, setUrl] = useState(workspace.websiteUrl ?? '');
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState(null);
  const [dev, setDev] = useState({ email: '', note: '' });
  const [sending, setSending] = useState(false);
  const [devErr, setDevErr] = useState(null);
  const g = GUIDES.find((x) => x.key === guide);

  const check = async (e) => {
    e.preventDefault();
    setChecking(true);
    setResult(null);
    try {
      const r = await api.post(`/w/${workspace.id}/bots/${embed.key}/widget/check`, { url });
      setResult(r.result);
      qc.setQueryData(['widget', workspace.id, embed.key], (old) =>
        old ? { ...old, installs: r.installs } : old,
      );
      qc.invalidateQueries({ queryKey: ['overview', workspace.id] });
    } catch (err) {
      setResult({ status: 'error', message: err.message });
    } finally {
      setChecking(false);
    }
  };
  const sendDev = async (e) => {
    e.preventDefault();
    setSending(true);
    setDevErr(null);
    try {
      await api.post(
        `/w/${workspace.id}/bots/${embed.key}/widget/email`,
        dev.note ? dev : { email: dev.email },
      );
      toast.success(`Instructions sent to ${dev.email}`);
      setDev({ email: '', note: '' });
    } catch (err) {
      setDevErr(err.fields?.email ?? err.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle as="h3" className="text-base">
            1. Add this code to your website
          </CardTitle>
          <CardDescription>
            Paste it just before the closing &lt;/body&gt; tag on every page. One line, loads in the
            background.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Snippet code={embed.snippet} />
          <div>
            <p className="mb-2 text-sm font-medium">Step-by-step for your platform</p>
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Platform">
              {GUIDES.map((x) => (
                <button
                  key={x.key}
                  role="tab"
                  type="button"
                  aria-selected={guide === x.key}
                  onClick={() => setGuide(x.key)}
                  className={cn(
                    'rounded-full border px-3 py-1 text-xs font-medium',
                    guide === x.key
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                >
                  {x.name}
                </button>
              ))}
            </div>
            <ol
              className="mt-3 list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground"
              role="tabpanel"
            >
              {g.steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
            {g.key === 'wordpress' && (
              <a
                href={`/api/w/${workspace.id}/bots/${embed.key}/widget/wordpress.zip`}
                className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'mt-3')}
              >
                <Download className="size-4" /> Download WordPress plugin
              </a>
            )}
            {g.code && <Snippet className="mt-3" code={g.code(embed)} />}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle as="h3" className="text-base">
            2. Check it’s working
          </CardTitle>
          <CardDescription>
            We’ll look for the chat on your site. It also turns green on its own the first time it
            loads there.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={check} className="flex flex-col gap-2 sm:flex-row" noValidate>
            <Input
              aria-label="Your website address"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="yourbusiness.com"
              className="min-w-0 flex-1"
            />
            <Button type="submit" loading={checking} disabled={!url.trim()}>
              Check my site
            </Button>
          </form>
          {result && (
            <Alert
              variant={
                result.status === 'installed'
                  ? 'success'
                  : result.status === 'found'
                    ? 'info'
                    : 'warning'
              }
              title={
                result.status === 'installed'
                  ? 'Your chat is live on this site 🎉'
                  : result.status === 'found'
                    ? 'We found the code. Open your site once so it can say hello.'
                    : result.status === 'error'
                      ? result.message
                      : 'We couldn’t find the chat on that page yet'
              }
            >
              {result.status === 'not_found' &&
                (result.reachable
                  ? result.otherWidget
                    ? 'There’s a chat script on the page, but with a different assistant key. Copy the snippet above again.'
                    : 'Make sure the snippet is saved and published. If you use a tag manager, open your site once and check again.'
                  : 'We couldn’t open that page. Check the address, or open your site in a browser and check again.')}
            </Alert>
          )}
          {installs.length > 0 && (
            <Table>
              <THead>
                <TR>
                  <TH>Website</TH>
                  <TH>Last seen</TH>
                  <TH className="hidden sm:table-cell">First seen</TH>
                </TR>
              </THead>
              <TBody>
                {installs.map((i) => (
                  <TR key={i.host}>
                    <TD className="font-medium break-all">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
                        {i.host}
                      </span>
                    </TD>
                    <TD>{timeAgo(i.lastSeenAt)}</TD>
                    <TD className="hidden sm:table-cell">{formatDate(i.firstSeenAt)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle as="h3" className="text-base">
              Someone else runs your website?
            </CardTitle>
            <CardDescription>We’ll email them the code and simple instructions.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={sendDev} className="space-y-3" noValidate>
              <Field label="Their email" error={devErr}>
                {(a) => (
                  <Input
                    {...a}
                    type="email"
                    value={dev.email}
                    onChange={(e) => setDev({ ...dev, email: e.target.value })}
                    placeholder="developer@example.com"
                  />
                )}
              </Field>
              <Field label="Note" optional>
                {(a) => (
                  <Textarea
                    {...a}
                    rows={2}
                    maxLength={1000}
                    value={dev.note}
                    onChange={(e) => setDev({ ...dev, note: e.target.value })}
                  />
                )}
              </Field>
              <Button type="submit" loading={sending} disabled={!dev.email.trim()}>
                Send instructions
              </Button>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle as="h3" className="text-base">
              No website? Share your chat page
            </CardTitle>
            <CardDescription>
              A page just for your assistant. Put the link in your Instagram bio or print the QR
              code on receipts and flyers.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <img
              src={embed.qrUrl}
              alt="QR code for your chat page"
              className="size-32 shrink-0 rounded-lg border border-border bg-white p-1"
            />
            <div className="min-w-0 space-y-2">
              <p className="truncate text-sm font-medium" title={embed.hostedUrl}>
                {embed.hostedUrl.replace(/^https?:\/\//, '')}
              </p>
              <div className="flex flex-wrap gap-2">
                <CopyButton text={embed.hostedUrl} label="Copy link" />
                <a
                  href={embed.hostedUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  Open <ExternalLink className="size-4" />
                </a>
                <a
                  href={`${embed.qrUrl.replace(/svg$/, 'png')}?download=1`}
                  className={buttonVariants({ variant: 'outline', size: 'sm' })}
                >
                  <Download className="size-4" /> QR code
                </a>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle as="h3" className="text-base">
            Allowed websites
          </CardTitle>
          <CardDescription>
            Only show your chat on these domains (one per line). Leave empty to allow any site. Use
            *.example.com for all subdomains.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Field
            error={
              errors.allowedDomains ??
              Object.entries(errors).find(([k]) => k.startsWith('allowedDomains'))?.[1]
            }
          >
            {(a) => (
              <Textarea
                {...a}
                aria-label="Allowed websites"
                rows={3}
                value={c.allowedDomains.join('\n')}
                placeholder={'yourbusiness.com\n*.yourbusiness.com'}
                onChange={(e) => set({ allowedDomains: e.target.value.split('\n') })}
                onBlur={() =>
                  set({ allowedDomains: c.allowedDomains.map((d) => d.trim()).filter(Boolean) })
                }
              />
            )}
          </Field>
          <p className="mt-2 text-xs text-muted-foreground">Remember to press Save.</p>
        </CardContent>
      </Card>
    </div>
  );
}

export default function WidgetEditor() {
  const { workspace } = useWorkspace();
  const { botId } = useParams();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [tab, setTab] = useState('appearance');
  const widget = useQuery({
    queryKey: ['widget', workspace.id, botId],
    queryFn: () => api.get(`/w/${workspace.id}/bots/${botId}/widget`),
  });
  const bot = useQuery({
    queryKey: ['bot', workspace.id, botId],
    queryFn: () => api.get(`/w/${workspace.id}/bots/${botId}`),
  });
  const [c, setC] = useState(null);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [popupPreview, setPopupPreview] = useState(null);
  useEffect(() => {
    if (widget.data && !c) setC(widget.data.config);
  }, [widget.data, c]);
  const dirty = useMemo(
    () => c && widget.data && JSON.stringify(c) !== JSON.stringify(widget.data.config),
    [c, widget.data],
  );
  const set = (patch) => setC((s) => ({ ...s, ...patch }));

  if (widget.error) return <ErrorState error={widget.error} onRetry={widget.refetch} />;
  if (!c || !bot.data) return <Skeleton className="h-96 rounded-xl" />;

  // Photos save straight away (the upload is its own request), without touching other unsaved edits.
  const onPhoto = async (file) => {
    const r = file
      ? await uploadRaw(`/w/${workspace.id}/bots/${botId}/widget/avatar`, file)
      : await api.del(`/w/${workspace.id}/bots/${botId}/widget/avatar`);
    qc.setQueryData(['widget', workspace.id, botId], r);
    set({ avatarUrl: r.config.avatarUrl });
    toast.success(file ? 'Photo updated' : 'Photo removed');
  };

  const save = async () => {
    setSaving(true);
    setErrors({});
    setFormError(null);
    try {
      const body = {
        ...c,
        quickReplies: c.quickReplies.map((s) => s.trim()).filter(Boolean),
        allowedDomains: c.allowedDomains.map((s) => s.trim()).filter(Boolean),
        popups: (c.popups ?? []).map((p) => ({ ...p, message: p.message.trim() })),
      };
      if (!widget.data.gates.canCustomCss) delete body.customCss;
      const r = await api.patch(`/w/${workspace.id}/bots/${botId}/widget`, body);
      qc.setQueryData(['widget', workspace.id, botId], r);
      setC(r.config);
      toast.success('Saved. Your website chat is updated.');
    } catch (err) {
      setErrors(err.fields ?? {});
      setFormError(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <Link
        to={wsPath(workspace, 'channels')}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Channels
      </Link>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-semibold tracking-tight">Website chat</h1>
          <p className="text-sm text-muted-foreground">
            {bot.data.bot.name}
            {widget.data.installs.length ? (
              <Badge variant="success" className="ml-2">
                Installed
              </Badge>
            ) : (
              <Badge variant="warning" className="ml-2">
                Not installed yet
              </Badge>
            )}
          </p>
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            {dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
            <Button
              variant="outline"
              disabled={!dirty || saving}
              onClick={() => {
                setC(widget.data.config);
                setErrors({});
              }}
            >
              Discard
            </Button>
            <Button onClick={save} disabled={!dirty} loading={saving}>
              {saving && <Loader2 className="size-4 animate-spin" />} Save
            </Button>
          </div>
        )}
      </div>
      {formError && (
        <Alert
          className="mb-4"
          variant={formError.code === 'PLAN_FEATURE' ? 'warning' : 'danger'}
          title={formError.message}
        />
      )}
      {!canManage && (
        <Alert
          className="mb-4"
          title="You can view these settings. Ask an owner or admin to change them."
        />
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="min-w-0">
          <Tabs
            className="mb-5"
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'appearance', label: 'Appearance' },
              { value: 'behaviour', label: 'Behaviour' },
              { value: 'popups', label: 'Popups' },
              { value: 'install', label: 'Install' },
            ]}
          />
          <fieldset disabled={!canManage} className="min-w-0">
            {tab === 'appearance' && (
              <Appearance
                c={c}
                set={set}
                gates={widget.data.gates}
                errors={errors}
                onPhoto={onPhoto}
              />
            )}
            {tab === 'behaviour' && (
              <Behaviour c={c} set={set} errors={errors} timezone={workspace.timezone} />
            )}
            {tab === 'popups' && (
              <Popups
                c={c}
                set={set}
                errors={errors}
                stats={widget.data.popupStats}
                onPreview={(p) => setPopupPreview({ popup: p, at: Date.now() })}
              />
            )}
            {tab === 'install' && <Install data={widget.data} c={c} set={set} errors={errors} />}
          </fieldset>
        </div>
        <Preview
          botKey={botId}
          config={c}
          botName={bot.data.bot.name}
          popupPreview={popupPreview}
        />
      </div>
    </div>
  );
}
