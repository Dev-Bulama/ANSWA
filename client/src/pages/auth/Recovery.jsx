import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, MailCheck, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { useForm } from '@/hooks/useForm';
import { useMe } from '@/hooks/useSession';
import { AuthLayout, AuthLink } from '@/components/layout/AuthLayout';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';

export function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const form = useForm({ email: '' }, (v) => api.post('/auth/forgot-password', v), {
    onSuccess: () => setSent(true),
  });
  return (
    <AuthLayout
      title="Reset your password"
      subtitle="We’ll email you a link to choose a new one."
      footer={<AuthLink to="/app/login">Back to sign in</AuthLink>}
    >
      {sent ? (
        <Alert variant="success" title="Check your email">
          If an account exists for {form.values.email}, a reset link is on its way. It expires in 1
          hour.
        </Alert>
      ) : (
        <form onSubmit={form.onSubmit} className="space-y-4" noValidate>
          {form.formError && <Alert variant="danger" title={form.formError.message} />}
          <Field label="Email" error={form.errors.email}>
            {(a) => (
              <Input {...a} {...form.bind('email')} type="email" autoComplete="email" autoFocus />
            )}
          </Field>
          <Button type="submit" className="w-full" loading={form.submitting}>
            Send reset link
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const [done, setDone] = useState(false);
  const form = useForm(
    { password: '' },
    (v) =>
      api.post('/auth/reset-password', { token: params.get('token') ?? '', password: v.password }),
    {
      onSuccess: () => setDone(true),
    },
  );
  return (
    <AuthLayout title="Choose a new password" subtitle="You’ll be signed out of all other devices.">
      {done ? (
        <div className="space-y-4">
          <Alert variant="success" title="Password updated">
            You can now sign in with your new password.
          </Alert>
          <Link to="/app/login" className={buttonVariants({ className: 'w-full' })}>
            Sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={form.onSubmit} className="space-y-4" noValidate>
          {form.formError && (
            <Alert
              variant="danger"
              title={form.formError.message}
              action={<AuthLink to="/app/forgot-password">Get a new link</AuthLink>}
            />
          )}
          <Field label="New password" error={form.errors.password} hint="At least 10 characters.">
            {(a) => (
              <Input
                {...a}
                {...form.bind('password')}
                type="password"
                autoComplete="new-password"
                autoFocus
              />
            )}
          </Field>
          <Button type="submit" className="w-full" loading={form.submitting}>
            Save new password
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const [state, setState] = useState('pending');
  const [error, setError] = useState('');
  const ran = useRef(false);
  const { data: me } = useMe();
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    api
      .post('/auth/verify-email', { token: params.get('token') ?? '' })
      .then(() => {
        setState('ok');
        qc.invalidateQueries({ queryKey: ['me'] });
      })
      .catch((e) => {
        setState('error');
        setError(e.message);
      });
  }, [params, qc]);
  const home = me?.workspaces?.[0] ? `/app/w/${me.workspaces[0].id}` : '/app/login';
  return (
    <AuthLayout title="Email confirmation">
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        {state === 'pending' && (
          <MailCheck className="size-10 animate-pulse text-primary" aria-hidden />
        )}
        {state === 'ok' && <CheckCircle2 className="size-10 text-success" aria-hidden />}
        {state === 'error' && <XCircle className="size-10 text-danger" aria-hidden />}
        <p className="font-medium" role="status">
          {state === 'pending'
            ? 'Confirming your email…'
            : state === 'ok'
              ? 'Your email is confirmed. Thank you!'
              : error}
        </p>
        {state !== 'pending' && (
          <Link to={home} className={buttonVariants({ className: 'mt-2' })}>
            Continue
          </Link>
        )}
      </div>
    </AuthLayout>
  );
}

/** Link from the "confirm your new email" message (D-188). */
export function ConfirmEmailChange() {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const [state, setState] = useState('pending');
  const [message, setMessage] = useState('');
  const ran = useRef(false);
  const { data: me } = useMe();
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    api
      .post('/auth/email/confirm', { token: params.get('token') ?? '' })
      .then((r) => {
        setState('ok');
        setMessage(`Done. You now sign in with ${r.email}.`);
        qc.invalidateQueries({ queryKey: ['me'] });
      })
      .catch((e) => {
        setState('error');
        setMessage(e.message);
      });
  }, [params, qc]);
  const home = me?.workspaces?.[0] ? `/app/w/${me.workspaces[0].id}` : '/app/login';
  return (
    <AuthLayout title="New email address">
      <div className="flex flex-col items-center gap-3 py-4 text-center">
        {state === 'pending' && (
          <MailCheck className="size-10 animate-pulse text-primary" aria-hidden />
        )}
        {state === 'ok' && <CheckCircle2 className="size-10 text-success" aria-hidden />}
        {state === 'error' && <XCircle className="size-10 text-danger" aria-hidden />}
        <p className="font-medium" role="status">
          {state === 'pending' ? 'Confirming your new email…' : message}
        </p>
        {state !== 'pending' && (
          <Link to={home} className={buttonVariants({ className: 'mt-2' })}>
            Continue
          </Link>
        )}
      </div>
    </AuthLayout>
  );
}

export function AcceptInvite() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: me } = useMe();
  const {
    data: invite,
    error,
    isLoading,
  } = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api.get(`/auth/invitations/${token}`),
  });
  const [busy, setBusy] = useState(false);
  const [acceptError, setAcceptError] = useState(null);
  const accept = async () => {
    setBusy(true);
    setAcceptError(null);
    try {
      const r = await api.post('/auth/invitations/accept', { token });
      await qc.invalidateQueries({ queryKey: ['me'] });
      navigate(`/app/w/${r.workspaceId}`);
    } catch (e) {
      setAcceptError(e);
    } finally {
      setBusy(false);
    }
  };
  if (isLoading) return <AuthLayout title="Loading invitation…" />;
  if (error)
    return (
      <AuthLayout title="Invitation not available">
        <Alert variant="danger" title={error.message} />
      </AuthLayout>
    );
  const signedIn = Boolean(me?.user);
  return (
    <AuthLayout
      title={`Join ${invite.workspace}`}
      subtitle={`${invite.inviter ?? 'A teammate'} invited ${invite.email} as ${invite.role}.`}
    >
      {acceptError && <Alert variant="danger" title={acceptError.message} className="mb-4" />}
      {signedIn ? (
        <Button className="w-full" onClick={accept} loading={busy}>
          Accept invitation
        </Button>
      ) : invite.hasAccount ? (
        <Link
          to={`/app/login?next=${encodeURIComponent(`/app/invite?token=${token}`)}`}
          className={buttonVariants({ className: 'w-full' })}
        >
          Sign in to accept
        </Link>
      ) : (
        <Link
          to={`/app/register?invite=${token}`}
          className={buttonVariants({ className: 'w-full' })}
        >
          Create your account
        </Link>
      )}
    </AuthLayout>
  );
}
