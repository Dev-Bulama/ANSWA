import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useForm } from '@/hooks/useForm';
import { AuthLayout, AuthLink } from '@/components/layout/AuthLayout';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';

export function afterLogin(data, navigate, next) {
  if (next && next.startsWith('/app/')) return navigate(next);
  const first = data.workspaces?.[0];
  if (data.user?.platformRole && !first) return navigate('/app/admin');
  if (data.marketer && !first) return navigate('/app/marketer');
  navigate(first ? `/app/w/${first.id}` : '/app/new-workspace');
}

export default function Login() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const [step, setStep] = useState('password');
  const [useRecovery, setUseRecovery] = useState(false);
  const next = params.get('next');

  const done = (data) => {
    qc.setQueryData(['me'], data);
    afterLogin(data, navigate, next);
  };

  const pw = useForm({ email: '', password: '' }, (v) => api.post('/auth/login', v), {
    onSuccess: (data) => (data.twoFactorRequired ? setStep('2fa') : done(data)),
  });
  const tf = useForm(
    { code: '', recoveryCode: '' },
    (v) =>
      api.post(
        '/auth/login/2fa',
        useRecovery ? { recoveryCode: v.recoveryCode } : { code: v.code },
      ),
    {
      onSuccess: done,
    },
  );

  if (step === '2fa') {
    return (
      <AuthLayout
        title="Two-factor authentication"
        subtitle={
          useRecovery
            ? 'Enter one of your recovery codes.'
            : 'Enter the 6-digit code from your authenticator app.'
        }
      >
        <form onSubmit={tf.onSubmit} className="space-y-4" noValidate>
          {tf.formError && <Alert variant="danger" title={tf.formError.message} />}
          {useRecovery ? (
            <Field label="Recovery code" error={tf.errors.recoveryCode ?? tf.errors.code}>
              {(a) => (
                <Input
                  {...a}
                  {...tf.bind('recoveryCode')}
                  autoComplete="off"
                  placeholder="abcd-efgh"
                  autoFocus
                />
              )}
            </Field>
          ) : (
            <Field label="Authentication code" error={tf.errors.code}>
              {(a) => (
                <Input
                  {...a}
                  {...tf.bind('code')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  className="text-center font-mono text-lg tracking-[0.4em]"
                  autoFocus
                />
              )}
            </Field>
          )}
          <Button type="submit" className="w-full" loading={tf.submitting}>
            Verify and sign in
          </Button>
          <button
            type="button"
            className="w-full text-center text-sm text-primary hover:underline"
            onClick={() => setUseRecovery((r) => !r)}
          >
            {useRecovery
              ? 'Use my authenticator app instead'
              : 'Lost your phone? Use a recovery code'}
          </button>
        </form>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to your dashboard."
      footer={
        <>
          New here? <AuthLink to="/app/register">Create a free account</AuthLink>
        </>
      }
    >
      <form onSubmit={pw.onSubmit} className="space-y-4" noValidate>
        {pw.formError && <Alert variant="danger" title={pw.formError.message} />}
        <Field label="Email" error={pw.errors.email}>
          {(a) => (
            <Input {...a} {...pw.bind('email')} type="email" autoComplete="email" autoFocus />
          )}
        </Field>
        <Field label="Password" error={pw.errors.password}>
          {(a) => (
            <Input
              {...a}
              {...pw.bind('password')}
              type="password"
              autoComplete="current-password"
            />
          )}
        </Field>
        <div className="flex justify-end text-sm">
          <AuthLink to="/app/forgot-password">Forgot password?</AuthLink>
        </div>
        <Button type="submit" className="w-full" loading={pw.submitting}>
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
