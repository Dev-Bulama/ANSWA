import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Check,
  Mail,
  MessageCircle,
  MessageSquareText,
  ShieldCheck,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { preview, smsSegments } from './common';

const STEPS = ['Audience', 'Message', 'Delivery', 'Review & send'];
const TYPES = [
  ['sms', 'SMS', MessageSquareText, 'Works on every phone'],
  ['whatsapp', 'WhatsApp', MessageCircle, 'Approved template'],
  ['email', 'Email', Mail, 'Free to send'],
];

const blank = {
  name: '',
  channelType: 'sms',
  channelId: '',
  audience: { segmentId: '', filters: { hasPhone: true } },
  variants: [
    { key: 'A', subject: '', body: 'Hi {{first_name|there}}, ', templateId: '', templateVars: [] },
  ],
  abSplit: 0,
  throttlePerMinute: 60,
  respectQuietHours: true,
  attributionDays: 7,
  scheduledAt: '',
};

function VariantEditor({ v, type, meta, channelId, onChange, errors, business }) {
  const templates = meta.templates.filter((t) => !channelId || t.channelId === channelId);
  const tpl = templates.find((t) => t.id === v.templateId);
  const vars = tpl ? [...new Set([...tpl.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1]))] : [];
  const seg = smsSegments(preview(v.body, undefined, business));
  const insert = (k) => onChange({ ...v, body: `${v.body ?? ''}{{${k}}}` });
  return (
    <div className="space-y-3">
      {type === 'email' && (
        <Field label="Subject" error={errors[`subject${v.key}`]}>
          {(p) => (
            <Input
              {...p}
              value={v.subject ?? ''}
              onChange={(e) => onChange({ ...v, subject: e.target.value })}
              placeholder="New arrivals for {{first_name}}"
            />
          )}
        </Field>
      )}
      {type === 'whatsapp' ? (
        <>
          <Field
            label="Approved template"
            error={errors[`variant${v.key}`]}
            hint="WhatsApp only allows approved templates for broadcasts."
          >
            {(p) => (
              <Select
                {...p}
                value={v.templateId ?? ''}
                onChange={(e) => onChange({ ...v, templateId: e.target.value, templateVars: [] })}
              >
                <option value="">Choose a template…</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.language}, {t.category.toLowerCase()})
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {tpl && (
            <p className="rounded-lg bg-muted/60 p-3 text-sm whitespace-pre-wrap">{tpl.body}</p>
          )}
          {vars.map((n, i) => (
            <Field
              key={n}
              label={`Variable {{${n}}}`}
              hint="Text or a personalisation like {{first_name}}"
            >
              {(p) => (
                <Input
                  {...p}
                  value={v.templateVars?.[i] ?? ''}
                  onChange={(e) => {
                    const tv = [...(v.templateVars ?? [])];
                    tv[i] = e.target.value;
                    onChange({ ...v, templateVars: tv });
                  }}
                  placeholder={i === 0 ? '{{first_name}}' : ''}
                />
              )}
            </Field>
          ))}
        </>
      ) : (
        <Field label="Message" error={errors[`variant${v.key}`]}>
          {(p) => (
            <Textarea
              {...p}
              rows={type === 'email' ? 8 : 4}
              value={v.body ?? ''}
              onChange={(e) => onChange({ ...v, body: e.target.value })}
            />
          )}
        </Field>
      )}
      {type !== 'whatsapp' && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Insert:</span>
          {meta.variables.map((x) => (
            <button
              key={x.key}
              type="button"
              onClick={() => insert(x.key)}
              className="rounded-full border border-border px-2 py-0.5 text-xs hover:bg-muted"
            >
              {x.label}
            </button>
          ))}
        </div>
      )}
      {type === 'sms' && (
        <p className="text-xs text-muted-foreground">
          {seg.chars} characters · {seg.segments} SMS{seg.segments > 1 ? ' segments' : ''} per
          person{seg.unicode ? ' (special characters use more segments)' : ''}. Links are shortened
          to a tracked link when sent.
        </p>
      )}
    </div>
  );
}

export default function CampaignEditor() {
  const { campaignId } = useParams();
  const { workspace } = useWorkspace();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [step, setStep] = useState(0);
  const [c, setC] = useState(campaignId ? null : blank);
  const [id, setId] = useState(campaignId ?? null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [est, setEst] = useState(null);
  const [when, setWhen] = useState('now');
  const meta = useQuery({
    queryKey: ['campaigns-meta', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/campaigns/meta`),
  });
  const existing = useQuery({
    queryKey: ['campaign', workspace.id, campaignId],
    queryFn: () => api.get(`/w/${workspace.id}/campaigns/${campaignId}`),
    enabled: Boolean(campaignId),
  });
  useEffect(() => {
    const x = existing.data?.campaign;
    if (!x) return;
    setC({
      name: x.name,
      channelType: x.channelType,
      channelId: x.channel?.id ?? '',
      audience: { segmentId: x.audience.segmentId ?? '', filters: x.audience.filters ?? {} },
      variants: x.variants.map((v) => ({ ...v, templateId: v.templateId ?? '' })),
      abSplit: x.abSplit,
      throttlePerMinute: x.throttlePerMinute,
      respectQuietHours: x.respectQuietHours,
      attributionDays: x.attributionDays,
      scheduledAt: x.scheduledAt ? x.scheduledAt.slice(0, 16) : '',
    });
    if (x.scheduledAt) setWhen('later');
  }, [existing.data]);
  if (meta.error || existing.error) return <ErrorState error={meta.error ?? existing.error} />;
  if (!c || !meta.data) return <Skeleton className="h-96 rounded-xl" />;
  const m = meta.data;
  const set = (patch) => setC({ ...c, ...patch });
  const setFilter = (k, v) =>
    set({ audience: { ...c.audience, filters: { ...c.audience.filters, [k]: v || undefined } } });
  const channels = m.channels.filter((x) => x.type === c.channelType);
  const body = () => ({
    ...c,
    channelId: c.channelType === 'email' ? null : c.channelId || channels[0]?.id || null,
    audience: c.audience.segmentId
      ? { segmentId: c.audience.segmentId }
      : { filters: c.audience.filters },
    variants: c.variants.map((v) => ({
      key: v.key,
      subject: v.subject || null,
      body: v.body || null,
      templateId: v.templateId || null,
      templateVars: v.templateVars ?? [],
    })),
    abSplit: c.variants.length > 1 ? Number(c.abSplit) || 50 : 0,
    throttlePerMinute: Number(c.throttlePerMinute),
    attributionDays: Number(c.attributionDays),
    scheduledAt: when === 'later' && c.scheduledAt ? new Date(c.scheduledAt).toISOString() : null,
  });
  const save = async () => {
    setErrors({});
    const b = { ...body(), name: c.name || `Campaign ${new Date().toLocaleDateString()}` };
    const r = id
      ? await api.put(`/w/${workspace.id}/campaigns/${id}`, b)
      : await api.post(`/w/${workspace.id}/campaigns`, b);
    setId(r.campaign.id);
    return r.campaign.id;
  };
  const next = async () => {
    setBusy(true);
    try {
      const cid = await save();
      if (step === 2)
        setEst((await api.post(`/w/${workspace.id}/campaigns/${cid}/preview`)).preview);
      setStep(step + 1);
    } catch (err) {
      setErrors(err.fields ?? {});
      toast.error(Object.values(err.fields ?? {})[0] ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    setBusy(true);
    try {
      const cid = await save();
      const r = await api.post(`/w/${workspace.id}/campaigns/${cid}/send`);
      qc.invalidateQueries({ queryKey: ['campaigns', workspace.id] });
      toast.success(r.campaign.status === 'scheduled' ? 'Campaign scheduled' : 'Sending now');
      nav(wsPath(workspace, `campaigns/${cid}`));
    } catch (err) {
      setErrors(err.fields ?? {});
      toast.error(Object.values(err.fields ?? {})[0] ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  const v0 = c.variants[0];
  return (
    <div className="mx-auto max-w-4xl">
      <Link
        to={wsPath(workspace, 'campaigns')}
        className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Campaigns
      </Link>
      <PageHeader
        title={campaignId ? 'Edit campaign' : 'New campaign'}
        description="Only contacts who agreed to marketing messages on this channel will receive it."
      />
      <ol className="mb-5 flex flex-wrap gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button
              type="button"
              onClick={() => i < step && setStep(i)}
              aria-current={i === step ? 'step' : undefined}
              className={cn(
                'flex items-center gap-2 rounded-full border px-3 py-1 text-sm',
                i === step
                  ? 'border-primary bg-primary/10 text-foreground'
                  : i < step
                    ? 'border-border text-foreground'
                    : 'border-border text-muted-foreground',
              )}
            >
              <span
                className={cn(
                  'grid size-5 place-items-center rounded-full text-xs',
                  i < step ? 'bg-primary text-primary-foreground' : 'bg-muted',
                )}
              >
                {i < step ? <Check className="size-3" /> : i + 1}
              </span>
              {s}
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Who should get it?</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Campaign name" error={errors.name}>
              {(p) => (
                <Input
                  {...p}
                  value={c.name}
                  onChange={(e) => set({ name: e.target.value })}
                  placeholder="Weekend promo"
                />
              )}
            </Field>
            <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Channel">
              {TYPES.map(([k, l, Icon, d]) => (
                <button
                  key={k}
                  type="button"
                  role="radio"
                  aria-checked={c.channelType === k}
                  onClick={() =>
                    set({
                      channelType: k,
                      audience: {
                        ...c.audience,
                        filters: {
                          ...c.audience.filters,
                          hasPhone: k !== 'email' || undefined,
                          hasEmail: k === 'email' || undefined,
                        },
                      },
                    })
                  }
                  className={cn(
                    'rounded-xl border p-3 text-left',
                    c.channelType === k ? 'border-primary bg-primary/5' : 'border-border',
                  )}
                >
                  <Icon className="mb-1 size-5" />
                  <span className="block font-medium">{l}</span>
                  <span className="text-xs text-muted-foreground">{d}</span>
                </button>
              ))}
            </div>
            {c.channelType !== 'email' && (
              <Field label="Send from" error={errors.channelId}>
                {(p) =>
                  channels.length ? (
                    <Select
                      {...p}
                      value={c.channelId || channels[0]?.id}
                      onChange={(e) => set({ channelId: e.target.value })}
                    >
                      {channels.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Alert
                      title={`No ${c.channelType === 'sms' ? 'SMS' : 'WhatsApp'} channel connected`}
                    >
                      <Link className="underline" to={wsPath(workspace, 'channels')}>
                        Connect one in Channels
                      </Link>{' '}
                      first.
                    </Alert>
                  )
                }
              </Field>
            )}
            <Field label="Audience">
              {(p) => (
                <Select
                  {...p}
                  value={c.audience.segmentId}
                  onChange={(e) => set({ audience: { ...c.audience, segmentId: e.target.value } })}
                >
                  <option value="">Filter contacts here</option>
                  {m.segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      Segment: {s.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            {!c.audience.segmentId && (
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Stage">
                  {(p) => (
                    <Select
                      {...p}
                      value={c.audience.filters.lifecycle ?? ''}
                      onChange={(e) => setFilter('lifecycle', e.target.value)}
                    >
                      <option value="">Everyone</option>
                      <option value="lead">Leads</option>
                      <option value="customer">Customers</option>
                    </Select>
                  )}
                </Field>
                <Field label="Seen in the last (days)" optional>
                  {(p) => (
                    <Input
                      {...p}
                      type="number"
                      min={1}
                      value={c.audience.filters.lastSeenDays ?? ''}
                      onChange={(e) =>
                        setFilter(
                          'lastSeenDays',
                          e.target.value ? Number(e.target.value) : undefined,
                        )
                      }
                    />
                  )}
                </Field>
                <Field label="Lead score at least" optional>
                  {(p) => (
                    <Input
                      {...p}
                      type="number"
                      min={0}
                      max={100}
                      value={c.audience.filters.scoreMin ?? ''}
                      onChange={(e) =>
                        setFilter('scoreMin', e.target.value ? Number(e.target.value) : undefined)
                      }
                    />
                  )}
                </Field>
              </div>
            )}
            <Alert variant="info" title="Consent is checked for every person">
              People without marketing consent on this channel, on your do-not-contact list, or who
              replied STOP are skipped automatically.
            </Alert>
          </CardContent>
        </Card>
      )}

      {step === 1 && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
          <Card className="min-w-0">
            <CardHeader className="flex-row items-center justify-between gap-2">
              <CardTitle>Message{c.variants.length > 1 ? 's' : ''}</CardTitle>
              <div className="flex items-center gap-2 text-sm">
                <span>A/B test</span>
                <Switch
                  label="A/B test"
                  checked={c.variants.length > 1}
                  onChange={(on) =>
                    set({ variants: on ? [v0, { ...v0, key: 'B' }] : [v0], abSplit: on ? 50 : 0 })
                  }
                />
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              {c.variants.map((v, i) => (
                <div key={v.key} className="min-w-0">
                  {c.variants.length > 1 && (
                    <p className="mb-2 text-sm font-semibold">Variant {v.key}</p>
                  )}
                  <VariantEditor
                    v={v}
                    type={c.channelType}
                    meta={m}
                    channelId={c.channelId || channels[0]?.id}
                    errors={errors}
                    business={workspace.name}
                    onChange={(nv) =>
                      set({ variants: c.variants.map((x, j) => (j === i ? nv : x)) })
                    }
                  />
                </div>
              ))}
              {c.variants.length > 1 && (
                <Field
                  label={`Send variant B to ${c.abSplit}% of the audience`}
                  hint="Everyone else gets A. Compare results on the campaign page."
                >
                  {(p) => (
                    <input
                      {...p}
                      type="range"
                      min={10}
                      max={90}
                      step={10}
                      value={c.abSplit}
                      onChange={(e) => set({ abSplit: Number(e.target.value) })}
                      className="w-full"
                    />
                  )}
                </Field>
              )}
            </CardContent>
          </Card>
          <Card className="min-w-0 self-start">
            <CardHeader>
              <CardTitle className="text-base">Preview</CardTitle>
              <CardDescription>As Ada Obi would see it</CardDescription>
            </CardHeader>
            <CardContent>
              {c.channelType === 'email' && (
                <p className="mb-2 text-sm font-semibold">
                  {preview(v0.subject, undefined, workspace.name) || 'Subject'}
                </p>
              )}
              <div className="rounded-2xl rounded-tl-sm bg-muted p-3 text-sm whitespace-pre-wrap break-words">
                {c.channelType === 'whatsapp'
                  ? (
                      m.templates.find((t) => t.id === v0.templateId)?.body ?? 'Choose a template'
                    ).replace(
                      /\{\{(\d+)\}\}/g,
                      (_, n) =>
                        preview(
                          v0.templateVars?.[Number(n) - 1] ?? '',
                          undefined,
                          workspace.name,
                        ) || `{{${n}}}`,
                    )
                  : preview(v0.body, undefined, workspace.name) || 'Your message'}
              </div>
              {c.channelType === 'email' && (
                <p className="mt-2 text-xs text-muted-foreground">
                  An unsubscribe link is added at the bottom.
                </p>
              )}
              {c.channelType === 'sms' && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Customers can reply STOP to opt out.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {step === 2 && (
        <Card>
          <CardHeader>
            <CardTitle>When and how fast</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="When">
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="when"
                  checked={when === 'now'}
                  onChange={() => setWhen('now')}
                />{' '}
                Send now
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="when"
                  checked={when === 'later'}
                  onChange={() => setWhen('later')}
                />{' '}
                Schedule
              </label>
              {when === 'later' && (
                <Input
                  type="datetime-local"
                  aria-label="Send at"
                  className="w-56"
                  value={c.scheduledAt}
                  onChange={(e) => set({ scheduledAt: e.target.value })}
                />
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field
                label="Messages per minute"
                hint="Slower sending protects your number’s reputation."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={1}
                    max={600}
                    value={c.throttlePerMinute}
                    onChange={(e) => set({ throttlePerMinute: e.target.value })}
                  />
                )}
              </Field>
              <Field
                label="Count sales for (days)"
                hint="Orders and bookings within this many days of the message are credited to the campaign."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={1}
                    max={90}
                    value={c.attributionDays}
                    onChange={(e) => set({ attributionDays: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium">Respect quiet hours</p>
                <p className="text-xs text-muted-foreground">
                  Messages due at night (in each person’s time zone) wait until morning.
                </p>
              </div>
              <Switch
                label="Respect quiet hours"
                checked={c.respectQuietHours}
                onChange={(on) => set({ respectQuietHours: on })}
              />
            </div>
          </CardContent>
        </Card>
      )}

      {step === 3 && est && (
        <div className="grid gap-4 md:grid-cols-2">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <ShieldCheck className="size-5" /> Audience check
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="text-3xl font-semibold tabular-nums">{est.eligible.toLocaleString()}</p>
              <p className="text-muted-foreground">
                of {est.total.toLocaleString()} contacts will receive it
                {est.deferred ? ` (${est.deferred} wait for quiet hours to end)` : ''}.
              </p>
              {Object.entries(est.excluded).map(([reason, n]) => (
                <div key={reason} className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{reason}</span>
                  <Badge variant="secondary">{n}</Badge>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Estimated cost</CardTitle>
              <CardDescription>{est.cost.note}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="text-3xl font-semibold tabular-nums">{est.cost.label}</p>
              {est.cost.lines.map((l) => (
                <p key={l.label} className="text-muted-foreground">
                  {l.label}
                </p>
              ))}
              <p className="text-muted-foreground">
                Takes about {est.durationMinutes} minute{est.durationMinutes === 1 ? '' : 's'} to
                send.
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="mt-5 flex flex-wrap justify-between gap-2">
        <Button
          variant="outline"
          onClick={() => (step ? setStep(step - 1) : nav(wsPath(workspace, 'campaigns')))}
        >
          {step ? 'Back' : 'Cancel'}
        </Button>
        <div className="flex gap-2">
          {step < 3 && (
            <Button
              variant="ghost"
              onClick={async () => {
                try {
                  await save();
                  toast.success('Draft saved');
                  qc.invalidateQueries({ queryKey: ['campaigns', workspace.id] });
                } catch (err) {
                  setErrors(err.fields ?? {});
                  toast.error(err.message);
                }
              }}
            >
              Save draft
            </Button>
          )}
          {step < 3 ? (
            <Button onClick={next} loading={busy}>
              Continue
            </Button>
          ) : (
            <Button onClick={send} loading={busy} disabled={!est?.eligible}>
              {when === 'later' ? 'Schedule campaign' : `Send to ${est?.eligible ?? 0} people`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
