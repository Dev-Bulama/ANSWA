import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatMoney } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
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
import { Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { ReceptionistTabs } from './common';

const lines = (v) => (v ?? []).map((x) => x.trim()).filter(Boolean);

const VOICES = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse',
  'marin',
  'cedar',
];
const LANGS = [
  ['en-US', 'English (US)'],
  ['en-GB', 'English (UK)'],
  ['en-NG', 'English (Nigeria)'],
  ['fr-FR', 'French'],
  ['es-ES', 'Spanish'],
];

function Row({ label, hint, children }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm font-medium">{label}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export default function ReceptionistSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['receptionist', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist`),
  });
  const bots = useQuery({
    queryKey: ['bots', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bots`),
  });
  const phoneVoices = useQuery({
    queryKey: ['phone-voices', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/phone-voices`),
    staleTime: 10 * 60 * 1000,
  });
  const [s, setS] = useState(null);
  const [c, setC] = useState(null);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (q.data) {
      setS(q.data.settings);
      setC(q.data.compliance);
    }
  }, [q.data]);
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const set = (k, v) => setS({ ...s, [k]: v });
  const sub = (k, kk, v) => setS({ ...s, [k]: { ...s[k], [kk]: v } });
  const save = async () => {
    setSaving(true);
    setErrors({});
    try {
      const { settings } = await api.patch(`/w/${workspace.id}/receptionist/settings`, {
        ...s,
        ringSeconds: Number(s.ringSeconds),
        avgJobValue: Math.round(Number(s.avgJobValue) || 0),
        transfer: {
          ...s.transfer,
          keywords: s.transfer.keywords.filter(Boolean),
          vipNumbers: lines(s.transfer.vipNumbers),
        },
        blockedNumbers: lines(s.blockedNumbers),
      });
      const { compliance } = await api.patch(`/w/${workspace.id}/receptionist/compliance`, c);
      qc.setQueryData(['receptionist', workspace.id], { ...q.data, settings, compliance });
      toast.success('Saved');
    } catch (err) {
      setErrors(err.fields ?? {});
      toast.error(Object.values(err.fields ?? {})[0] ?? err.message);
    } finally {
      setSaving(false);
    }
  };
  const dis = !canManage;
  return (
    <div>
      <PageHeader
        title="AI Receptionist"
        description="How your assistant answers the phone, when it hands over, and how it follows up."
      />
      <ReceptionistTabs />
      {!s || !c ? (
        <Skeleton className="h-[40rem] rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2">
                Answering{' '}
                {q.data.realtime ? (
                  <Badge variant="success">Natural voice</Badge>
                ) : (
                  <Badge variant="secondary">Speech menu</Badge>
                )}
              </CardTitle>
              <CardDescription>
                {q.data.realtime
                  ? 'Calls are answered by a natural, real-time voice.'
                  : 'Calls use the speech assistant. Natural real-time voice turns on when the platform enables it.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Row
                label="AI receptionist on"
                hint="Off: calls forward to your phone or go to voicemail."
              >
                <Switch
                  label="AI receptionist on"
                  checked={s.enabled}
                  disabled={dis}
                  onChange={(v) => set('enabled', v)}
                />
              </Row>
              <Field label="Knowledge from">
                {(p) => (
                  <Select
                    {...p}
                    disabled={dis}
                    value={s.botId ?? ''}
                    onChange={(e) => set('botId', e.target.value || null)}
                  >
                    <option value="">Your first assistant</option>
                    {(bots.data?.bots ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field
                label="Greeting"
                error={errors.greeting}
                hint="{{business}} becomes your business name."
              >
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    disabled={dis}
                    value={s.greeting}
                    onChange={(e) => set('greeting', e.target.value)}
                  />
                )}
              </Field>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Voice">
                  {(p) => (
                    <Select
                      {...p}
                      disabled={dis}
                      value={s.voice}
                      onChange={(e) => set('voice', e.target.value)}
                    >
                      {VOICES.map((v) => (
                        <option key={v} value={v}>
                          {v[0].toUpperCase() + v.slice(1)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Language">
                  {(p) => (
                    <Select
                      {...p}
                      disabled={dis}
                      value={s.language}
                      onChange={(e) => set('language', e.target.value)}
                    >
                      {LANGS.map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                <Field label="Style">
                  {(p) => (
                    <Select
                      {...p}
                      disabled={dis}
                      value={s.style}
                      onChange={(e) => set('style', e.target.value)}
                    >
                      <option value="friendly">Friendly</option>
                      <option value="professional">Professional</option>
                      <option value="calm">Calm</option>
                      <option value="energetic">Energetic</option>
                    </Select>
                  )}
                </Field>
              </div>
              {phoneVoices.data?.available && (
                <Field
                  label="Phone voice"
                  hint={
                    phoneVoices.data.error ??
                    'The voice callers hear on your Voicebip lines. Nigerian accents are listed first.'
                  }
                >
                  {(p) => (
                    <Select
                      {...p}
                      disabled={dis || !phoneVoices.data.voices.length}
                      value={s.phoneVoice ?? ''}
                      onChange={(e) => set('phoneVoice', e.target.value)}
                    >
                      <option value="">Default voice</option>
                      {phoneVoices.data.voices.map((v) => (
                        <option key={v.id} value={v.id}>
                          {[
                            v.name,
                            v.gender === 'female' ? 'Female' : v.gender === 'male' ? 'Male' : null,
                            v.accent === 'nigerian'
                              ? 'Nigerian accent'
                              : v.accent === 'african'
                                ? 'African accent'
                                : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              <Row
                label="Say it’s an AI assistant"
                hint="Recommended, and required in some places."
              >
                <Switch
                  label="Say it’s an AI assistant"
                  checked={s.aiDisclosure}
                  disabled={dis}
                  onChange={(v) => set('aiDisclosure', v)}
                />
              </Row>
              <Row label="Record calls" hint={`Plays “${s.recording.disclosure}” first.`}>
                <Switch
                  label="Record calls"
                  checked={s.recording.enabled}
                  disabled={dis}
                  onChange={(v) => sub('recording', 'enabled', v)}
                />
              </Row>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Routing</CardTitle>
              <CardDescription>
                Open hours come from Bookings → Settings. Right now you’re{' '}
                {q.data.openNow ? 'open' : 'closed'}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="When open">
                  {(p) => (
                    <Select
                      {...p}
                      disabled={dis}
                      value={s.whenOpen}
                      onChange={(e) => set('whenOpen', e.target.value)}
                    >
                      <option value="ai">AI answers</option>
                      <option value="forward_then_ai">Ring my phone, then AI</option>
                      <option value="forward">Ring my phone, then voicemail</option>
                    </Select>
                  )}
                </Field>
                <Field label="When closed">
                  {(p) => (
                    <Select
                      {...p}
                      disabled={dis}
                      value={s.whenClosed}
                      onChange={(e) => set('whenClosed', e.target.value)}
                    >
                      <option value="ai">AI answers</option>
                      <option value="voicemail">Voicemail</option>
                    </Select>
                  )}
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
                <Field
                  label="Your phone"
                  optional
                  error={errors.forwardTo}
                  hint="Rung first when you choose “Ring my phone”."
                >
                  {(p) => (
                    <Input
                      {...p}
                      type="tel"
                      disabled={dis}
                      value={s.forwardTo}
                      onChange={(e) => set('forwardTo', e.target.value)}
                    />
                  )}
                </Field>
                <Field label="Ring for (s)" error={errors.ringSeconds}>
                  {(p) => (
                    <Input
                      {...p}
                      type="number"
                      min={5}
                      max={60}
                      disabled={dis}
                      value={s.ringSeconds}
                      onChange={(e) => set('ringSeconds', e.target.value)}
                    />
                  )}
                </Field>
              </div>
              <Row label="Transfer urgent calls" hint="Emergencies, “a real person”, VIP callers.">
                <Switch
                  label="Transfer urgent calls"
                  checked={s.transfer.enabled}
                  disabled={dis}
                  onChange={(v) => sub('transfer', 'enabled', v)}
                />
              </Row>
              {s.transfer.enabled && (
                <>
                  <Field label="Transfer to" error={errors['transfer.number'] ?? errors.transfer}>
                    {(p) => (
                      <Input
                        {...p}
                        type="tel"
                        disabled={dis}
                        value={s.transfer.number}
                        onChange={(e) => sub('transfer', 'number', e.target.value)}
                      />
                    )}
                  </Field>
                  <Field label="Transfer when the caller says" hint="Comma-separated.">
                    {(p) => (
                      <Input
                        {...p}
                        disabled={dis}
                        value={s.transfer.keywords.join(', ')}
                        onChange={(e) =>
                          sub(
                            'transfer',
                            'keywords',
                            e.target.value.split(',').map((x) => x.trimStart()),
                          )
                        }
                      />
                    )}
                  </Field>
                  <Field label="VIP numbers (always transferred)" optional hint="One per line.">
                    {(p) => (
                      <Textarea
                        {...p}
                        rows={2}
                        disabled={dis}
                        value={s.transfer.vipNumbers.join('\n')}
                        onChange={(e) =>
                          sub(
                            'transfer',
                            'vipNumbers',
                            // Empty lines are dropped on save, so Enter can start a new line.
                            e.target.value.split('\n'),
                          )
                        }
                      />
                    )}
                  </Field>
                </>
              )}
              <Field
                label="Blocked numbers"
                optional
                hint="One per line. These callers are hung up on before the AI answers, so they use no minutes."
              >
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    disabled={dis}
                    value={(s.blockedNumbers ?? []).join('\n')}
                    onChange={(e) => set('blockedNumbers', e.target.value.split('\n'))}
                  />
                )}
              </Field>
              <Field label="Voicemail greeting" error={errors.voicemailGreeting}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    disabled={dis}
                    value={s.voicemailGreeting}
                    onChange={(e) => set('voicemailGreeting', e.target.value)}
                  />
                )}
              </Field>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Follow-up &amp; alerts</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Row
                label="Missed-call text-back"
                hint="Texts callers who hang up or can’t get through, within seconds."
              >
                <Switch
                  label="Missed-call text-back"
                  checked={s.missedCallTextBack.enabled}
                  disabled={dis}
                  onChange={(v) => sub('missedCallTextBack', 'enabled', v)}
                />
              </Row>
              {s.missedCallTextBack.enabled && (
                <Field label="Text-back message">
                  {(p) => (
                    <Textarea
                      {...p}
                      rows={2}
                      disabled={dis}
                      value={s.missedCallTextBack.message}
                      onChange={(e) => sub('missedCallTextBack', 'message', e.target.value)}
                    />
                  )}
                </Field>
              )}
              <Field
                label="Text me a summary after each call"
                optional
                hint="Your mobile number. Email and push follow your notification settings."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="tel"
                    disabled={dis}
                    value={s.alerts.sms}
                    onChange={(e) => sub('alerts', 'sms', e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Average job value"
                hint={`Used for “revenue saved”. ${s.avgJobValue ? formatMoney(Number(s.avgJobValue), workspace.currency) : ''}`}
              >
                {(p) => (
                  <Input
                    {...p}
                    type="number"
                    min={0}
                    disabled={dis}
                    value={Number(s.avgJobValue) / 100}
                    onChange={(e) => set('avgJobValue', Math.round(Number(e.target.value) * 100))}
                  />
                )}
              </Field>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Speed-to-lead &amp; compliance</CardTitle>
              <CardDescription>
                Replies to new leads respect the do-not-contact list, STOP replies and quiet hours
                in the lead’s time zone.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Row label="Reply to new leads automatically">
                <Switch
                  label="Reply to new leads automatically"
                  checked={c.speedToLead.enabled}
                  disabled={dis}
                  onChange={(v) => setC({ ...c, speedToLead: { ...c.speedToLead, enabled: v } })}
                />
              </Row>
              <div className="flex flex-wrap gap-4">
                {[
                  ['sms', 'Text (SMS)'],
                  ['whatsapp', 'WhatsApp template'],
                ].map(([k, l]) => (
                  <label key={k} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      disabled={dis}
                      checked={c.speedToLead.channels.includes(k)}
                      onChange={(e) =>
                        setC({
                          ...c,
                          speedToLead: {
                            ...c.speedToLead,
                            channels: e.target.checked
                              ? [...c.speedToLead.channels, k]
                              : c.speedToLead.channels.filter((x) => x !== k),
                          },
                        })
                      }
                    />
                    {l}
                  </label>
                ))}
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={dis}
                    checked={c.speedToLead.call}
                    onChange={(e) =>
                      setC({ ...c, speedToLead: { ...c.speedToLead, call: e.target.checked } })
                    }
                  />
                  AI calls them too
                </label>
              </div>
              <Field label="First message" hint="{{name}} and {{business}} are filled in.">
                {(p) => (
                  <Textarea
                    {...p}
                    rows={2}
                    disabled={dis}
                    value={c.speedToLead.message}
                    onChange={(e) =>
                      setC({ ...c, speedToLead: { ...c.speedToLead, message: e.target.value } })
                    }
                  />
                )}
              </Field>
              <Row
                label="Quiet hours"
                hint="No automatic texts or calls in this window (their local time); they’re sent when it ends."
              >
                <Switch
                  label="Quiet hours"
                  checked={c.quietHours.enabled}
                  disabled={dis}
                  onChange={(v) => setC({ ...c, quietHours: { ...c.quietHours, enabled: v } })}
                />
              </Row>
              {c.quietHours.enabled && (
                <div className="flex items-center gap-2">
                  <Input
                    type="time"
                    aria-label="Quiet from"
                    className="w-32"
                    disabled={dis}
                    value={c.quietHours.start}
                    onChange={(e) =>
                      setC({ ...c, quietHours: { ...c.quietHours, start: e.target.value } })
                    }
                  />
                  <span className="text-muted-foreground">to</span>
                  <Input
                    type="time"
                    aria-label="Quiet until"
                    className="w-32"
                    disabled={dis}
                    value={c.quietHours.end}
                    onChange={(e) =>
                      setC({ ...c, quietHours: { ...c.quietHours, end: e.target.value } })
                    }
                  />
                </div>
              )}
              <Field label="Consent wording on your forms" error={errors.formConsentText}>
                {(p) => (
                  <Textarea
                    {...p}
                    rows={3}
                    disabled={dis}
                    value={c.formConsentText}
                    onChange={(e) => setC({ ...c, formConsentText: e.target.value })}
                  />
                )}
              </Field>
            </CardContent>
            {canManage && (
              <CardFooter className="justify-end">
                <Button onClick={save} loading={saving}>
                  Save all settings
                </Button>
              </CardFooter>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
