import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { setAfterAuth } from '@/lib/afterAuth';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { api } from '@/lib/api';
import { useForm } from '@/hooks/useForm';
import { useBootstrap } from '@/hooks/useSession';
import { AuthLayout, AuthLink } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';
import { afterLogin } from './Login';

function guessCountry() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  if (tz === 'Africa/Lagos') return 'NG';
  if (tz.startsWith('America/')) return 'US';
  if (tz === 'Africa/Accra') return 'GH';
  if (tz === 'Africa/Nairobi') return 'KE';
  if (tz === 'Africa/Johannesburg') return 'ZA';
  if (tz === 'Europe/London') return 'GB';
  return 'NG';
}

export default function Register() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const inviteToken = params.get('invite');
  // Marketers programme (D-213): ?as=marketer signs up a marketer; ?m=ID prefills the marketer who sent them.
  const asMarketer = !inviteToken && params.get('as') === 'marketer';
  const { data: boot } = useBootstrap();
  const { data: invite } = useQuery({
    queryKey: ['invite', inviteToken],
    queryFn: () => api.get(`/auth/invitations/${inviteToken}`),
    enabled: Boolean(inviteToken),
  });
  const [showPw, setShowPw] = useState(false);

  const form = useForm(
    {
      name: '',
      email: '',
      password: '',
      workspaceName: '',
      country: guessCountry(),
      website2: '',
      marketerId: (params.get('m') ?? '').toUpperCase().slice(0, 24),
      phone: '',
    },
    (v) =>
      api.post('/auth/register', {
        ...v,
        website2: v.website2 || undefined,
        workspaceName: asMarketer ? undefined : v.workspaceName || undefined,
        inviteToken: inviteToken || undefined,
        marketerId: asMarketer || inviteToken ? undefined : v.marketerId.trim() || undefined,
        phone: asMarketer ? v.phone.trim() || undefined : undefined,
        asMarketer: asMarketer || undefined,
      }),
    {
      onSuccess: (data) => {
        // New businesses go straight into the setup wizard (prefilled from the homepage trial).
        // Set before the session lands in the cache: the guest-only guard redirects right away.
        const ws = data.workspaces?.[0];
        if (asMarketer) setAfterAuth('/app/marketer');
        else if (!inviteToken && ws) {
          const website = params.get('website');
          setAfterAuth(
            `/app/w/${ws.id}/onboarding${website ? `?website=${encodeURIComponent(website)}` : ''}`,
          );
        }
        qc.setQueryData(['me'], data);
        if (asMarketer) navigate('/app/marketer');
        else if (!(!inviteToken && ws)) afterLogin(data, navigate);
      },
    },
  );
  useEffect(() => {
    if (invite?.email) form.setValues((v) => ({ ...v, email: invite.email }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invite?.email]);

  const min = boot?.passwordMinLength ?? 10;
  const pwLen = form.values.password.length;

  if (boot && !boot.registrationOpen && !inviteToken) {
    return (
      <AuthLayout
        title="Sign-ups are paused"
        subtitle="We’re not accepting new accounts right now."
      >
        <AuthLink to="/app/login">Back to sign in</AuthLink>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={
        invite
          ? `Join ${invite.workspace}`
          : asMarketer
            ? 'Become a marketer'
            : 'Create your AI front desk'
      }
      subtitle={
        invite
          ? `${invite.inviter} invited you as ${invite.role}.`
          : asMarketer
            ? 'Get your marketer ID and earn for every business you bring in that subscribes.'
            : 'Free to start. No card needed. Live in minutes.'
      }
      footer={
        <>
          Already have an account?{' '}
          <AuthLink to={`/app/login${inviteToken ? `?next=/app/invite?token=${inviteToken}` : ''}`}>
            Sign in
          </AuthLink>
          {!invite && (
            <span className="mt-2 block">
              {asMarketer ? (
                <AuthLink to="/app/register">Sign up a business instead</AuthLink>
              ) : (
                <>
                  Want to earn by bringing in businesses?{' '}
                  <AuthLink to="/app/register?as=marketer">Become a marketer</AuthLink>
                </>
              )}
            </span>
          )}
        </>
      }
    >
      <form onSubmit={form.onSubmit} className="space-y-4" noValidate>
        {form.formError && <Alert variant="danger" title={form.formError.message} />}
        {/* Bot trap (D-204): off-screen and skipped by keyboard and screen readers; people never fill it. */}
        <div
          className="pointer-events-none absolute -left-[9999px] h-px w-px overflow-hidden"
          aria-hidden="true"
        >
          <label>
            Website
            <input
              type="text"
              name="website2"
              tabIndex={-1}
              autoComplete="off"
              value={form.values.website2}
              onChange={(e) => form.setValues((v) => ({ ...v, website2: e.target.value }))}
            />
          </label>
        </div>
        <Field label="Your name" error={form.errors.name}>
          {(a) => <Input {...a} {...form.bind('name')} autoComplete="name" autoFocus />}
        </Field>
        <Field label="Work email" error={form.errors.email}>
          {(a) => (
            <Input
              {...a}
              {...form.bind('email')}
              type="email"
              autoComplete="email"
              readOnly={Boolean(invite)}
            />
          )}
        </Field>
        <Field label="Password" error={form.errors.password}>
          {(a) => (
            <div className="relative">
              <Input
                {...a}
                {...form.bind('password')}
                type={showPw ? 'text' : 'password'}
                autoComplete="new-password"
                className="pr-16"
              />
              <button
                type="button"
                onClick={() => setShowPw((s) => !s)}
                className="absolute inset-y-0 right-0 px-3 text-xs font-medium text-muted-foreground hover:text-foreground"
              >
                {showPw ? 'Hide' : 'Show'}
              </button>
            </div>
          )}
        </Field>
        {!form.errors.password && (
          <p
            className={`-mt-2 flex items-center gap-1.5 text-xs ${pwLen >= min ? 'text-success' : 'text-muted-foreground'}`}
          >
            <Check className="size-3.5" aria-hidden /> At least {min} characters
          </p>
        )}
        {asMarketer && (
          <Field label="Phone number" error={form.errors.phone} optional>
            {(a) => <Input {...a} {...form.bind('phone')} type="tel" autoComplete="tel" />}
          </Field>
        )}
        {!invite && !asMarketer && (
          <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
            <Field label="Business name" error={form.errors.workspaceName} optional>
              {(a) => (
                <Input
                  {...a}
                  {...form.bind('workspaceName')}
                  placeholder="e.g. Iya Bisi's Kitchen"
                  autoComplete="organization"
                />
              )}
            </Field>
            <Field label="Country" error={form.errors.country}>
              {(a) => (
                <Select {...a} {...form.bind('country')}>
                  <option value="NG">Nigeria</option>
                  <option value="US">United States</option>
                  <option value="GH">Ghana</option>
                  <option value="KE">Kenya</option>
                  <option value="ZA">South Africa</option>
                  <option value="GB">United Kingdom</option>
                  <option value="CA">Canada</option>
                </Select>
              )}
            </Field>
          </div>
        )}
        {!invite && !asMarketer && (
          <Field
            label="Marketer ID"
            error={form.errors.marketerId}
            optional
            hint="If a marketer told you about us, enter their ID."
          >
            {(a) => (
              <Input
                {...a}
                {...form.bind('marketerId')}
                placeholder="e.g. MK7Q2XH4"
                autoCapitalize="characters"
                className="uppercase"
              />
            )}
          </Field>
        )}
        <Button type="submit" className="w-full" size="lg" loading={form.submitting}>
          {invite
            ? 'Create account and join'
            : asMarketer
              ? 'Create my marketer account'
              : 'Create my account'}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          By continuing you agree to the{' '}
          <a href="/legal/terms" className="underline">
            Terms
          </a>{' '}
          and{' '}
          <a href="/legal/privacy" className="underline">
            Privacy Policy
          </a>
          .
        </p>
      </form>
    </AuthLayout>
  );
}
