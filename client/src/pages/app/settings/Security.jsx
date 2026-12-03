import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, KeyRound, Laptop, ShieldCheck, Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { describeUserAgent, timeAgo } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useMe } from '@/hooks/useSession';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, Input } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { TableSkeleton } from '@/components/ui/table';

function PasswordCard() {
  const form = useForm(
    { currentPassword: '', newPassword: '' },
    (v) => api.post('/auth/password', v),
    {
      onSuccess: (r) => {
        toast.success(
          r.otherSessionsRevoked
            ? `Password changed. Signed out of ${r.otherSessionsRevoked} other device(s).`
            : 'Password changed',
        );
        form.setValues({ currentPassword: '', newPassword: '' });
      },
    },
  );
  return (
    <Card>
      <form onSubmit={form.onSubmit} noValidate>
        <CardHeader>
          <CardTitle>Password</CardTitle>
          <CardDescription>Changing it signs you out everywhere else.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {form.formError && (
            <Alert variant="danger" title={form.formError.message} className="sm:col-span-2" />
          )}
          <Field label="Current password" error={form.errors.currentPassword}>
            {(a) => (
              <Input
                {...a}
                {...form.bind('currentPassword')}
                type="password"
                autoComplete="current-password"
              />
            )}
          </Field>
          <Field
            label="New password"
            error={form.errors.newPassword ?? form.errors.password}
            hint="At least 10 characters."
          >
            {(a) => (
              <Input
                {...a}
                {...form.bind('newPassword')}
                type="password"
                autoComplete="new-password"
              />
            )}
          </Field>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={form.submitting}>
            Update password
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/** @param {{ onDone?: () => void }} props onDone: after the recovery codes are closed. */
export function TwoFactorCard({ onDone } = {}) {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const enabled = me.user.twoFactorEnabled;
  const [setup, setSetup] = useState(null);
  const [codes, setCodes] = useState(null);
  const [disableOpen, setDisableOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const closeCodes = () => {
    setCodes(null);
    onDone?.();
  };

  const start = async () => {
    setStarting(true);
    try {
      setSetup(await api.post('/auth/2fa/setup'));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setStarting(false);
    }
  };
  const enable = useForm({ code: '' }, (v) => api.post('/auth/2fa/enable', v), {
    onSuccess: (r) => {
      setSetup(null);
      setCodes(r.recoveryCodes);
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const disable = useForm({ password: '', code: '' }, (v) => api.post('/auth/2fa/disable', v), {
    successMessage: 'Two-factor authentication turned off',
    onSuccess: () => {
      setDisableOpen(false);
      qc.invalidateQueries({ queryKey: ['me'] });
    },
  });

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2">
            Two-factor authentication{' '}
            {enabled ? <Badge variant="success">On</Badge> : <Badge variant="secondary">Off</Badge>}
          </CardTitle>
          <CardDescription>
            Use an authenticator app (Google Authenticator, Authy, 1Password) for a code at sign-in.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {enabled ? (
          <Button variant="outline" onClick={() => setDisableOpen(true)}>
            Turn off
          </Button>
        ) : (
          <Button onClick={start} loading={starting}>
            <ShieldCheck /> Set up two-factor
          </Button>
        )}
      </CardContent>

      <Dialog
        open={Boolean(setup)}
        onClose={() => setSetup(null)}
        title="Set up two-factor authentication"
        description="Scan the QR code with your authenticator app, then enter the 6-digit code it shows."
      >
        {setup && (
          <form onSubmit={enable.onSubmit} className="space-y-4" noValidate>
            <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
              <img
                src={setup.qrDataUrl}
                alt="QR code for your authenticator app"
                className="h-44 w-44 rounded-lg border border-border bg-white p-1"
              />
              <div className="min-w-0 space-y-2 text-sm">
                <p className="text-muted-foreground">Can’t scan? Enter this key manually:</p>
                <code className="block break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">
                  {setup.secret}
                </code>
              </div>
            </div>
            <Field label="6-digit code" error={enable.errors.code ?? enable.formError?.message}>
              {(a) => (
                <Input
                  {...a}
                  {...enable.bind('code')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="font-mono tracking-[0.3em]"
                />
              )}
            </Field>
            <Button type="submit" className="w-full" loading={enable.submitting}>
              Verify and turn on
            </Button>
          </form>
        )}
      </Dialog>

      <Dialog
        open={Boolean(codes)}
        onClose={closeCodes}
        title="Save your recovery codes"
        description="Each code works once if you lose your phone. Store them somewhere safe. They won’t be shown again."
      >
        {codes && (
          <div className="space-y-4">
            <ul className="grid grid-cols-2 gap-2 rounded-lg bg-muted p-3 font-mono text-sm">
              {codes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => {
                  navigator.clipboard?.writeText(codes.join('\n'));
                  toast.success('Copied');
                }}
              >
                <Copy /> Copy
              </Button>
              <Button className="flex-1" onClick={closeCodes}>
                I’ve saved them
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={disableOpen}
        onClose={() => setDisableOpen(false)}
        title="Turn off two-factor?"
        description="Your account will be protected by your password only."
      >
        <form onSubmit={disable.onSubmit} className="space-y-4" noValidate>
          {disable.formError && <Alert variant="danger" title={disable.formError.message} />}
          <Field label="Password" error={disable.errors.password}>
            {(a) => (
              <Input
                {...a}
                {...disable.bind('password')}
                type="password"
                autoComplete="current-password"
              />
            )}
          </Field>
          <Field label="Authenticator code" error={disable.errors.code}>
            {(a) => <Input {...a} {...disable.bind('code')} inputMode="numeric" maxLength={6} />}
          </Field>
          <Button
            type="submit"
            variant="destructive"
            className="w-full"
            loading={disable.submitting}
          >
            Turn off two-factor
          </Button>
        </form>
      </Dialog>
    </Card>
  );
}

function SessionsCard() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api.get('/auth/sessions'),
  });
  const revoke = async (id) => {
    await api.del(`/auth/sessions/${id}`);
    toast.success('Device signed out');
    qc.invalidateQueries({ queryKey: ['sessions'] });
  };
  const revokeOthers = async () => {
    const r = await api.post('/auth/sessions/revoke-others');
    toast.success(`Signed out of ${r.revoked} other device(s)`);
    qc.invalidateQueries({ queryKey: ['sessions'] });
  };
  const sessions = data?.sessions ?? [];
  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>Where you’re signed in</CardTitle>
          <CardDescription>Sign out of any device you don’t recognise.</CardDescription>
        </div>
        {sessions.length > 1 && (
          <Button variant="outline" size="sm" onClick={revokeOthers}>
            Sign out others
          </Button>
        )}
      </CardHeader>
      <CardContent className="p-0">
        {isLoading ? (
          <TableSkeleton rows={2} cols={3} />
        ) : (
          <ul className="divide-y divide-border">
            {sessions.map((s) => {
              const mobile = /iPhone|Android|Mobile/.test(s.userAgent ?? '');
              const Icon = mobile ? Smartphone : Laptop;
              return (
                <li key={s.id} className="flex items-center gap-3 px-5 py-3.5">
                  <Icon className="size-5 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {describeUserAgent(s.userAgent)}{' '}
                      {s.current && (
                        <Badge variant="success" className="ml-1">
                          This device
                        </Badge>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {s.ip ?? 'Unknown IP'} · active {timeAgo(s.lastSeenAt)}
                    </p>
                  </div>
                  {!s.current && (
                    <Button variant="ghost" size="sm" onClick={() => revoke(s.id)}>
                      Sign out
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function DeleteAccountCard() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const form = useForm({ password: '', confirm: '' }, (v) => api.post('/auth/delete-account', v), {
    onSuccess: () => {
      qc.clear();
      navigate('/app/login');
      toast.success('Your account was deleted');
    },
  });
  return (
    <Card className="border-danger/30">
      <CardHeader>
        <CardTitle className="text-danger">Delete my account</CardTitle>
        <CardDescription>
          Removes your login. Workspaces where you are the only owner are deleted too.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="destructive" onClick={() => setOpen(true)}>
          <KeyRound /> Delete account
        </Button>
      </CardContent>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delete your account?"
        description="This can’t be undone."
      >
        <form onSubmit={form.onSubmit} className="space-y-4" noValidate>
          {form.formError && <Alert variant="danger" title={form.formError.message} />}
          <Field label="Password" error={form.errors.password}>
            {(a) => (
              <Input
                {...a}
                {...form.bind('password')}
                type="password"
                autoComplete="current-password"
              />
            )}
          </Field>
          <Field label='Type "DELETE" to confirm' error={form.errors.confirm}>
            {(a) => <Input {...a} {...form.bind('confirm')} autoComplete="off" />}
          </Field>
          <Button
            type="submit"
            variant="destructive"
            className="w-full"
            loading={form.submitting}
            disabled={form.values.confirm !== 'DELETE'}
          >
            Delete my account
          </Button>
        </form>
      </Dialog>
    </Card>
  );
}

export default function Security() {
  return (
    <>
      <TwoFactorCard />
      <PasswordCard />
      <SessionsCard />
      <DeleteAccountCard />
    </>
  );
}
