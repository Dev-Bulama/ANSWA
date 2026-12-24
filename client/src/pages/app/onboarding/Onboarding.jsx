import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Check,
  Globe,
  Loader2,
  MessageCircle,
  PhoneCall,
  Sparkles,
  Store,
  Palette,
  Eye,
  Code2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { cn, titleCase } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, ErrorState, Skeleton } from '@/components/ui/misc';
import { Snippet } from '../channels/common';

const STEPS = [
  { key: 'business', label: 'Business', icon: Store },
  { key: 'website', label: 'Website', icon: Globe },
  { key: 'brand', label: 'Look', icon: Palette },
  { key: 'preview', label: 'Preview', icon: Eye },
  { key: 'install', label: 'Go live', icon: Code2 },
];
const SWATCHES = ['#0f766e', '#4f46e5', '#2563eb', '#16a34a', '#ea580c', '#db2777', '#111827'];

function Stepper({ current }) {
  const idx = STEPS.findIndex((s) => s.key === current);
  return (
    <ol className="mb-8 flex items-center gap-2" aria-label="Setup progress">
      {STEPS.map((s, i) => (
        <li
          key={s.key}
          className="flex min-w-0 flex-1 items-center gap-2"
          aria-current={i === idx ? 'step' : undefined}
        >
          <span
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold',
              i < idx
                ? 'bg-success text-white'
                : i === idx
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground',
            )}
          >
            {i < idx ? <Check className="size-4" aria-label="Done" /> : i + 1}
          </span>
          <span
            className={cn(
              'hidden truncate text-sm md:inline',
              i === idx ? 'font-semibold' : 'text-muted-foreground',
            )}
          >
            {s.label}
          </span>
          {i < STEPS.length - 1 && <span className="h-px min-w-3 flex-1 bg-border" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

function StepCard({ title, description, children, footer }) {
  return (
    <Card>
      <CardContent className="p-6 sm:p-8">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1.5 text-muted-foreground">{description}</p>}
        <div className="mt-6">{children}</div>
        {footer && (
          <div className="mt-8 flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            {footer}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function BusinessStep({ state, save, busy }) {
  const { data: meta } = useQuery({
    queryKey: ['ws-meta'],
    queryFn: () => api.get('/workspaces/meta'),
  });
  const [v, setV] = useState({
    name: state.business.name ?? '',
    industry: state.business.industry ?? '',
    description: state.business.description ?? '',
    phone: state.business.phone ?? '',
  });
  const [errors, setErrors] = useState({});
  const submit = async (e) => {
    e.preventDefault();
    const errs = await save({ business: { ...v, industry: v.industry || null }, step: 'website' });
    if (errs) setErrors(errs);
  };
  return (
    <form onSubmit={submit} noValidate>
      <StepCard
        title="Tell us about your business"
        description="Your assistant uses this to introduce itself and answer the basics."
        footer={
          <>
            <span />
            <Button type="submit" loading={busy}>
              Continue
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Business name" error={errors['business.name']}>
            {(a) => (
              <Input {...a} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
            )}
          </Field>
          <Field label="What kind of business is it?" error={errors['business.industry']}>
            {(a) => (
              <Select
                {...a}
                value={v.industry}
                onChange={(e) => setV({ ...v, industry: e.target.value })}
              >
                <option value="">Choose…</option>
                {(meta?.industries ?? []).map((i) => (
                  <option key={i} value={i}>
                    {meta?.industryLabels?.[i] ?? titleCase(i.replace(/_/g, ' '))}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field
            label="What do you do?"
            optional
            hint="One or two sentences, e.g. “Home-style Nigerian food with delivery across Lagos.”"
            error={errors['business.description']}
          >
            {(a) => (
              <Textarea
                {...a}
                rows={2}
                maxLength={500}
                value={v.description}
                onChange={(e) => setV({ ...v, description: e.target.value })}
              />
            )}
          </Field>
          <Field label="Business phone" optional error={errors['business.phone']}>
            {(a) => (
              <Input
                {...a}
                type="tel"
                value={v.phone}
                onChange={(e) => setV({ ...v, phone: e.target.value })}
                placeholder="+234 803 000 0000"
              />
            )}
          </Field>
        </div>
      </StepCard>
    </form>
  );
}

function WebsiteStep({ state, save, busy, learn }) {
  const [params] = useSearchParams();
  const [url, setUrl] = useState(state.business.websiteUrl ?? params.get('website') ?? '');
  const [error, setError] = useState(null);
  const [learning, setLearning] = useState(false);
  const go = async (e) => {
    e.preventDefault();
    setError(null);
    setLearning(true);
    try {
      await learn(url);
    } catch (err) {
      setError(err.fields?.url ?? err.message);
    } finally {
      setLearning(false);
    }
  };
  return (
    <form onSubmit={go} noValidate>
      <StepCard
        title="Let your assistant read your website"
        description="We’ll read up to 20 pages and learn your services, prices, hours and FAQs. You can add documents and Q&As later."
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => save({ step: 'brand', skipWebsite: true })}
              disabled={learning || busy}
            >
              I don’t have a website
            </Button>
            <Button type="submit" loading={learning} disabled={!url.trim()}>
              <Sparkles className="size-4" /> Read my website
            </Button>
          </>
        }
      >
        <Field label="Website address" error={error}>
          {(a) => (
            <Input
              {...a}
              autoFocus
              inputMode="url"
              placeholder="yourbusiness.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          )}
        </Field>
        {learning && (
          <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2 className="size-4 animate-spin" /> Reading your homepage…
          </p>
        )}
      </StepCard>
    </form>
  );
}

function Learned({ state }) {
  const s = state.suggestions;
  const src = state.source;
  if (!s && !src) return null;
  return (
    <Alert
      variant="success"
      title={`We read ${state.business.websiteUrl?.replace(/^https?:\/\//, '').replace(/\/$/, '') ?? 'your website'}`}
      className="mb-6"
    >
      <span className="block">
        {s?.summary && <>“{s.summary}” </>}
        {src && (
          <span className="mt-1 inline-flex items-center gap-1.5 text-xs">
            {src.status === 'ready' ? (
              <Check className="size-3.5" />
            ) : (
              <Loader2 className="size-3.5 animate-spin" />
            )}
            {src.status === 'ready'
              ? `${src.documents} pages learned`
              : `Learning more pages in the background${src.documents ? ` (${src.documents} so far)` : ''}…`}
          </span>
        )}
      </span>
    </Alert>
  );
}

function BrandStep({ state, save, busy }) {
  const s = state.suggestions ?? {};
  const w = state.bot?.widget ?? {};
  const [v, setV] = useState({
    color: (w.color !== '#0f766e' ? w.color : s.color) || w.color || SWATCHES[0],
    greeting:
      state.bot?.persona?.greeting &&
      !/^Hi there! 👋 How can I help/.test(state.bot.persona.greeting)
        ? state.bot.persona.greeting
        : s.greeting || state.bot?.persona?.greeting || '',
    quickReplies: (w.quickReplies?.length ? w.quickReplies : (s.quickReplies ?? [])).join('\n'),
    whatsappNumber: w.whatsappNumber || (s.whatsapp ? `+${s.whatsapp}` : ''),
    phoneNumber: w.phoneNumber || s.phone || state.business.phone || '',
  });
  const [errors, setErrors] = useState({});
  const submit = async (e) => {
    e.preventDefault();
    const errs = await save({
      brand: {
        ...v,
        quickReplies: v.quickReplies
          .split('\n')
          .map((q) => q.trim())
          .filter(Boolean)
          .slice(0, 6),
      },
      step: 'preview',
    });
    if (errs) setErrors(errs);
  };
  return (
    <form onSubmit={submit} noValidate>
      <StepCard
        title="Make it yours"
        description="Pick your colour and how your assistant says hello."
        footer={
          <>
            <Button variant="ghost" onClick={() => save({ step: 'website' })}>
              Back
            </Button>
            <Button type="submit" loading={busy}>
              See it on your site
            </Button>
          </>
        }
      >
        <Learned state={state} />
        <div className="space-y-5">
          <Field label="Brand colour" error={errors['brand.color']}>
            {() => (
              <div className="flex flex-wrap items-center gap-2">
                {[...new Set([s.color, ...SWATCHES].filter(Boolean))].map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Use ${c}${c === s.color ? ' (from your website)' : ''}`}
                    onClick={() => setV({ ...v, color: c })}
                    className={cn(
                      'size-9 rounded-full border-2',
                      v.color === c ? 'border-foreground' : 'border-transparent',
                    )}
                    style={{ background: c }}
                  />
                ))}
                <input
                  type="color"
                  aria-label="Pick a custom colour"
                  value={v.color}
                  onChange={(e) => setV({ ...v, color: e.target.value })}
                  className="size-9 cursor-pointer rounded-full border border-border bg-card p-0"
                />
              </div>
            )}
          </Field>
          <Field label="Greeting" error={errors['brand.greeting']}>
            {(a) => (
              <Textarea
                {...a}
                rows={2}
                maxLength={300}
                value={v.greeting}
                onChange={(e) => setV({ ...v, greeting: e.target.value })}
              />
            )}
          </Field>
          <Field
            label="Quick replies"
            optional
            hint="Buttons customers can tap. One per line."
            error={errors['brand.quickReplies']}
          >
            {(a) => (
              <Textarea
                {...a}
                rows={3}
                value={v.quickReplies}
                onChange={(e) => setV({ ...v, quickReplies: e.target.value })}
              />
            )}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="WhatsApp number" optional error={errors['brand.whatsappNumber']}>
              {(a) => (
                <Input
                  {...a}
                  type="tel"
                  value={v.whatsappNumber}
                  onChange={(e) => setV({ ...v, whatsappNumber: e.target.value })}
                  placeholder="+234 803 000 0000"
                />
              )}
            </Field>
            <Field label="Phone for click-to-call" optional error={errors['brand.phoneNumber']}>
              {(a) => (
                <Input
                  {...a}
                  type="tel"
                  value={v.phoneNumber}
                  onChange={(e) => setV({ ...v, phoneNumber: e.target.value })}
                />
              )}
            </Field>
          </div>
        </div>
      </StepCard>
    </form>
  );
}

function PreviewStep({ state, save, busy }) {
  return (
    <StepCard
      title="Here’s your assistant on your website"
      description="Open the chat and ask it something a customer would ask. It answers from what it learned."
      footer={
        <>
          <Button variant="ghost" onClick={() => save({ step: 'brand' })}>
            Back
          </Button>
          <Button loading={busy} onClick={() => save({ step: 'install' })}>
            Looks good, put it live
          </Button>
        </>
      }
    >
      <div className="overflow-hidden rounded-xl border border-border shadow-sm">
        <div
          className="flex items-center gap-1.5 border-b border-border bg-muted/50 px-3 py-2"
          aria-hidden
        >
          <span className="size-2.5 rounded-full bg-danger/40" />
          <span className="size-2.5 rounded-full bg-warning/50" />
          <span className="size-2.5 rounded-full bg-success/50" />
          <span className="ml-2 truncate text-xs text-muted-foreground">
            {state.business.websiteUrl ?? 'your website'}
          </span>
        </div>
        <iframe
          title="Your website with the assistant"
          src={`/demo-site?bot=${state.bot.id}&preview=1`}
          className="block h-[560px] w-full bg-white"
        />
      </div>
    </StepCard>
  );
}

function InstallStep({ state, save, busy }) {
  const { workspace } = useWorkspace();
  const { data } = useQuery({
    queryKey: ['widget', workspace.id, state.bot.id],
    queryFn: () => api.get(`/w/${workspace.id}/bots/${state.bot.id}/widget`),
  });
  return (
    <StepCard
      title="Put it live"
      description="Add one line to your website, or share your chat page. You can do this later from Channels."
      footer={
        <>
          <Button variant="ghost" onClick={() => save({ step: 'preview' })}>
            Back
          </Button>
          <Button loading={busy} onClick={() => save({ step: 'done' }, true)}>
            Finish setup
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        {data ? <Snippet code={data.embed.snippet} /> : <Skeleton className="h-16" />}
        <div className="flex flex-wrap gap-2 text-sm">
          <Link
            to={wsPath(workspace, `channels/web/${state.bot.id}`)}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            WordPress, Shopify, Wix & more
          </Link>
          {data && (
            <a
              href={data.embed.hostedUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              Open your chat page
            </a>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            [
              MessageCircle,
              'Connect WhatsApp',
              'Answer WhatsApp messages with the same assistant.',
              'channels',
            ],
            [
              PhoneCall,
              'Get an AI phone line',
              'Answer calls, book jobs and text back missed callers.',
              'receptionist/numbers',
            ],
          ].map(([Icon, title, body, path]) => (
            <Link
              key={title}
              to={wsPath(workspace, path)}
              className="flex gap-3 rounded-xl border border-border p-4 transition-colors hover:border-primary/40 hover:bg-primary/5"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                <Icon className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium">{title}</p>
                <p className="text-xs text-muted-foreground">{body}</p>
              </div>
            </Link>
          ))}
        </div>
      </div>
    </StepCard>
  );
}

export default function Onboarding() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const key = ['onboarding', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/onboarding`),
    refetchInterval: (query) =>
      ['queued', 'processing'].includes(query.state.data?.source?.status) ? 3000 : false,
  });
  const [busy, setBusy] = useState(false);
  const canEdit = ['owner', 'admin'].includes(workspace.role);
  useEffect(() => {
    if (!canEdit) navigate(wsPath(workspace), { replace: true });
  }, [canEdit, navigate, workspace]);

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="mx-auto h-96 max-w-3xl rounded-xl" />;
  const state = q.data;
  const step = state.step === 'done' ? 'install' : state.step;

  /** PATCH the wizard; returns field errors (or null). */
  const save = async (body, finish = false) => {
    setBusy(true);
    try {
      const next = await api.patch(`/w/${workspace.id}/onboarding`, body);
      qc.setQueryData(key, next);
      if (body.business || body.brand) {
        qc.invalidateQueries({ queryKey: ['me'] });
        qc.invalidateQueries({ queryKey: ['widget', workspace.id] });
      }
      if (finish) {
        qc.invalidateQueries({ queryKey: ['overview', workspace.id] });
        toast.success('You’re all set! Your AI assistant is ready.');
        navigate(wsPath(workspace));
      }
      window.scrollTo({ top: 0 });
      return null;
    } catch (err) {
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
      return err.fields ?? {};
    } finally {
      setBusy(false);
    }
  };
  const learn = async (url) => {
    const next = await api.post(`/w/${workspace.id}/onboarding/learn`, { url });
    qc.setQueryData(key, next);
    qc.invalidateQueries({ queryKey: ['me'] });
    window.scrollTo({ top: 0 });
  };

  const props = { state, save, busy };
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6 flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">Set up {state.business.name}</p>
        <Link
          to={wsPath(workspace)}
          className="text-sm text-muted-foreground hover:text-foreground"
        >
          Skip for now
        </Link>
      </div>
      <Stepper current={step} />
      {step === 'business' && <BusinessStep key="b" {...props} />}
      {step === 'website' && <WebsiteStep key="w" {...props} learn={learn} />}
      {step === 'brand' && <BrandStep key="r" {...props} />}
      {step === 'preview' && state.bot && <PreviewStep key="p" {...props} />}
      {step === 'install' && state.bot && <InstallStep key="i" {...props} />}
    </div>
  );
}
