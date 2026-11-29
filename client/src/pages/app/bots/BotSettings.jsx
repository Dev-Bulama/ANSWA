import { useState } from 'react';
import { useNavigate, useOutletContext, Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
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
import { Alert } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';
import { ModelSelect } from './common';

const LANGS = [
  ['auto', 'Match the customer'],
  ['en', 'English'],
  ['pcm', 'Nigerian Pidgin'],
  ['yo', 'Yoruba'],
  ['ha', 'Hausa'],
  ['ig', 'Igbo'],
  ['fr', 'French'],
  ['es', 'Spanish'],
];
const GUARDS = [
  ['stayOnTopic', 'Stay on topic', 'Politely decline questions unrelated to your business.'],
  [
    'handoffOnLowConfidence',
    'Offer a person when unsure',
    'When the answer isn’t in your knowledge, say so and offer human help (and log the question).',
  ],
  [
    'profanityFilter',
    'Abuse filter',
    'Calmly de-escalate abusive messages and bring in your team.',
  ],
  [
    'piiRedaction',
    'Hide personal details in logs',
    'Mask phone numbers, emails and card numbers in stored questions.',
  ],
  [
    'healthcare',
    'Healthcare mode',
    'Never ask for or store medical details; offer an appointment instead.',
  ],
];

export default function BotSettings() {
  const { workspace } = useWorkspace();
  const { bot, embedding, models } = useOutletContext();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [v, setV] = useState(() => ({
    name: bot.name,
    status: bot.status,
    model: { provider: bot.provider, model: bot.model },
    fallback: bot.fallbackModel
      ? { provider: bot.fallbackProvider, model: bot.fallbackModel }
      : null,
    embedMode: bot.embedMode,
    language: bot.language,
    persona: bot.persona,
    guardrails: bot.guardrails,
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const setP = (k, val) => setV((s) => ({ ...s, persona: { ...s.persona, [k]: val } }));
  const setG = (k, val) => setV((s) => ({ ...s, guardrails: { ...s.guardrails, [k]: val } }));

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      await api.patch(`/w/${workspace.id}/bots/${bot.id}`, {
        name: v.name,
        status: v.status,
        provider: v.model.provider,
        model: v.model.model,
        fallbackProvider: v.fallback?.provider ?? null,
        fallbackModel: v.fallback?.model ?? null,
        embedMode: v.embedMode,
        language: v.language,
        persona: v.persona,
        guardrails: v.guardrails,
      });
      toast.success('Assistant settings saved');
      qc.invalidateQueries({ queryKey: ['bot', workspace.id, bot.id] });
      qc.invalidateQueries({ queryKey: ['bots', workspace.id] });
    } catch (err) {
      setErrors(err.fields ?? {});
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    await api.del(`/w/${workspace.id}/bots/${bot.id}`);
    toast.success('Assistant deleted');
    qc.invalidateQueries({ queryKey: ['bots', workspace.id] });
    navigate(wsPath(workspace, 'bots'));
  };

  return (
    <form onSubmit={save} className="space-y-6">
      {!canManage && <Alert>Only owners and admins can change these settings.</Alert>}
      <fieldset disabled={!canManage} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Basics</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name}>
              {(a) => (
                <Input
                  {...a}
                  value={v.name}
                  onChange={(e) => setV((s) => ({ ...s, name: e.target.value }))}
                />
              )}
            </Field>
            <Field label="Status" hint="Paused assistants don’t reply on any channel.">
              {(a) => (
                <Select
                  {...a}
                  value={v.status}
                  onChange={(e) => setV((s) => ({ ...s, status: e.target.value }))}
                >
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                </Select>
              )}
            </Field>
            <Field
              label="Language"
              hint="Replies in the customer’s language unless you choose one."
            >
              {(a) => (
                <Select
                  {...a}
                  value={v.language}
                  onChange={(e) => setV((s) => ({ ...s, language: e.target.value }))}
                >
                  {LANGS.map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Tone">
              {(a) => (
                <Select
                  {...a}
                  value={v.persona.tone}
                  onChange={(e) => setP('tone', e.target.value)}
                >
                  <option value="friendly">Friendly</option>
                  <option value="professional">Professional</option>
                  <option value="playful">Playful</option>
                  <option value="formal">Formal</option>
                </Select>
              )}
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>AI model</CardTitle>
            <CardDescription>
              Which model writes replies. The backup is used automatically if the main provider has
              an outage.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Main model" error={errors.model}>
              {(a) => (
                <ModelSelect
                  {...a}
                  models={models}
                  value={v.model}
                  onChange={(m) => m && setV((s) => ({ ...s, model: m }))}
                />
              )}
            </Field>
            <Field label="Backup model" optional>
              {(a) => (
                <ModelSelect
                  {...a}
                  models={models}
                  value={v.fallback}
                  allowNone
                  onChange={(m) => setV((s) => ({ ...s, fallback: m }))}
                />
              )}
            </Field>
            <Field
              label="Knowledge search"
              className="sm:col-span-2"
              hint={`Active now: ${embedding.label}`}
            >
              {(a) => (
                <Select
                  {...a}
                  value={v.embedMode}
                  onChange={(e) => setV((s) => ({ ...s, embedMode: e.target.value }))}
                >
                  <option value="auto">Automatic (best available)</option>
                  <option value="openai">OpenAI embeddings</option>
                  <option value="voyage">Voyage AI embeddings</option>
                  <option value="fulltext">Keyword search only</option>
                </Select>
              )}
            </Field>
            {embedding.mode === 'fulltext' && (
              <Alert variant="warning" className="sm:col-span-2" title="Keyword search only">
                Claude has no embeddings API, so without an OpenAI or Voyage key your assistant
                matches on keywords.{' '}
                <Link className="underline" to={wsPath(workspace, 'settings/ai')}>
                  Add a key
                </Link>{' '}
                for meaning-based search.
              </Alert>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Personality & messages</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Greeting" error={errors['persona.greeting']}>
              {(a) => (
                <Input
                  {...a}
                  value={v.persona.greeting}
                  onChange={(e) => setP('greeting', e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Extra instructions"
              hint="e.g. “Always mention free delivery on orders over ₦20,000.” Keep it short."
              optional
            >
              {(a) => (
                <Textarea
                  {...a}
                  value={v.persona.instructions}
                  onChange={(e) => setP('instructions', e.target.value)}
                  rows={4}
                  maxLength={4000}
                />
              )}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="When it doesn’t know">
                {(a) => (
                  <Textarea
                    {...a}
                    value={v.persona.fallbackMessage}
                    onChange={(e) => setP('fallbackMessage', e.target.value)}
                    rows={3}
                  />
                )}
              </Field>
              <Field label="When a customer asks for a person">
                {(a) => (
                  <Textarea
                    {...a}
                    value={v.persona.handoffMessage}
                    onChange={(e) => setP('handoffMessage', e.target.value)}
                    rows={3}
                  />
                )}
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Guardrails</CardTitle>
            <CardDescription>Keep your assistant safe, on-brand and honest.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {GUARDS.map(([k, label, hint]) => (
              <div key={k} className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-sm font-medium">{label}</p>
                  <p className="text-sm text-muted-foreground">{hint}</p>
                </div>
                <Switch
                  checked={Boolean(v.guardrails[k])}
                  onChange={(val) => setG(k, val)}
                  label={label}
                  disabled={!canManage}
                />
              </div>
            ))}
            <Field
              label={`Confidence needed before answering: ${Math.round((v.guardrails.confidenceThreshold ?? 0.3) * 100)}%`}
              hint="Higher means it says “I’m not sure” more often."
            >
              {(a) => (
                <input
                  {...a}
                  type="range"
                  min={0.1}
                  max={0.8}
                  step={0.05}
                  value={v.guardrails.confidenceThreshold ?? 0.3}
                  onChange={(e) => setG('confidenceThreshold', Number(e.target.value))}
                  className="w-full accent-[var(--primary)]"
                />
              )}
            </Field>
          </CardContent>
          {canManage && (
            <CardFooter>
              <Button type="submit" loading={saving}>
                Save settings
              </Button>
            </CardFooter>
          )}
        </Card>
      </fieldset>

      {canManage && (
        <Card className="border-danger/30">
          <CardHeader>
            <CardTitle className="text-danger">Delete assistant</CardTitle>
            <CardDescription>
              Removes it and everything it learned. Channels using it stop replying.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button type="button" variant="destructive" onClick={() => setDeleting(true)}>
              Delete assistant
            </Button>
          </CardContent>
        </Card>
      )}
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={remove}
        destructive
        title={`Delete ${bot.name}?`}
        confirmLabel="Delete"
        description="This can’t be undone."
      />
    </form>
  );
}
