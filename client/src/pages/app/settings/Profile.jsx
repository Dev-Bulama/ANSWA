import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Camera, Mail, Trash2 } from 'lucide-react';
import { api, uploadRaw } from '@/lib/api';
import { toast } from 'sonner';
import { useForm } from '@/hooks/useForm';
import { useMe } from '@/hooks/useSession';
import { useTheme } from '@/hooks/useTheme';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Alert, Avatar } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';

/** Change the sign-in email (D-188): password + new address → confirmation link to the new address. */
function ChangeEmailDialog({ current, onClose, onDone }) {
  const form = useForm({ newEmail: '', password: '' }, (v) => api.post('/auth/email', v), {
    onSuccess: (r) => {
      toast.success(`We sent a confirmation link to ${r.pendingEmail}.`);
      onDone();
    },
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="Change your email"
      description={`You sign in with ${current}. We'll send a link to the new address; it takes over once you open it.`}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="change-email" loading={form.submitting}>
            <Mail className="size-4" /> Send confirmation link
          </Button>
        </>
      }
    >
      <form id="change-email" onSubmit={form.onSubmit} noValidate className="space-y-4">
        <Field label="New email" error={form.errors.newEmail}>
          {(a) => <Input {...a} {...form.bind('newEmail')} type="email" autoComplete="email" />}
        </Field>
        <Field label="Your password" hint="To make sure it's you." error={form.errors.password}>
          {(a) => (
            <Input
              {...a}
              {...form.bind('password')}
              type="password"
              autoComplete="current-password"
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export default function Profile() {
  const { data } = useMe();
  const qc = useQueryClient();
  const { theme, setTheme } = useTheme();
  const user = data.user;
  const form = useForm(
    { name: user.name, timezone: user.timezone ?? '' },
    (v) => api.patch('/auth/profile', { name: v.name, timezone: v.timezone || null }),
    {
      successMessage: 'Profile updated',
      onSuccess: (r) => qc.setQueryData(['me'], (old) => ({ ...old, user: r.user })),
    },
  );
  const fileRef = useRef(null);
  const [changingEmail, setChangingEmail] = useState(false);
  const cancelEmail = useMutation({
    mutationFn: () => api.del('/auth/email'),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
    onError: (e) => toast.error(e.message),
  });
  const setUser = (r) => {
    qc.setQueryData(['me'], (old) => ({ ...old, user: r.user }));
    // Team lists and the inbox show the new photo too.
    qc.invalidateQueries({ queryKey: ['members'] });
  };
  const upload = useMutation({
    mutationFn: (file) => uploadRaw('/auth/avatar', file),
    onSuccess: (r) => {
      setUser(r);
      toast.success('Profile picture updated');
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.del('/auth/avatar'),
    onSuccess: (r) => {
      setUser(r);
      toast.success('Profile picture removed');
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <>
      <Card>
        <form onSubmit={form.onSubmit} noValidate>
          <CardHeader>
            <CardTitle>My profile</CardTitle>
            <CardDescription>How you appear to your team.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {user.pendingEmail && (
              <Alert
                title={`Check ${user.pendingEmail}`}
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    loading={cancelEmail.isPending}
                    onClick={() => cancelEmail.mutate()}
                  >
                    Cancel change
                  </Button>
                }
              >
                Open the link we sent there to start signing in with it. Until then, keep using{' '}
                {user.email}.
              </Alert>
            )}
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="group relative shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Change profile picture"
              >
                <Avatar name={form.values.name} src={user.avatarUrl} className="size-20 text-xl" />
                <span className="absolute bottom-0 right-0 grid size-7 place-items-center rounded-full border-2 border-card bg-primary text-primary-foreground">
                  <Camera className="size-3.5" />
                </span>
              </button>
              <div className="min-w-0 space-y-1.5">
                <p className="truncate font-medium">{user.email}</p>
                <p className="text-xs text-muted-foreground">
                  {user.emailVerified ? 'Email confirmed' : 'Email not confirmed yet'} ·{' '}
                  <button
                    type="button"
                    className="text-primary underline"
                    onClick={() => setChangingEmail(true)}
                  >
                    Change email
                  </button>
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    loading={upload.isPending}
                    onClick={() => fileRef.current?.click()}
                  >
                    <Camera className="size-4" /> {user.avatarUrl ? 'Change photo' : 'Upload photo'}
                  </Button>
                  {user.avatarUrl && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      loading={remove.isPending}
                      onClick={() => remove.mutate()}
                    >
                      <Trash2 className="size-4" /> Remove
                    </Button>
                  )}
                </div>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="sr-only"
                aria-label="Profile picture file"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) upload.mutate(file);
                }}
              />
            </div>
            <Field label="Full name" error={form.errors.name}>
              {(a) => <Input {...a} {...form.bind('name')} autoComplete="name" />}
            </Field>
            <Field
              label="Your timezone"
              hint="Used for your notifications. Leave empty to use the workspace timezone."
              error={form.errors.timezone}
              optional
            >
              {(a) => (
                <Select {...a} {...form.bind('timezone')}>
                  <option value="">Same as workspace</option>
                  {[
                    'Africa/Lagos',
                    'Africa/Accra',
                    'Africa/Nairobi',
                    'Europe/London',
                    'America/New_York',
                    'America/Chicago',
                    'America/Los_Angeles',
                  ].map((t) => (
                    <option key={t} value={t}>
                      {t.replace('_', ' ')}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={form.submitting}>
              Save
            </Button>
          </CardFooter>
        </form>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
          <CardDescription>Choose light or dark mode for this device.</CardDescription>
        </CardHeader>
        <CardContent className="flex gap-2">
          {['light', 'dark'].map((t) => (
            <Button
              key={t}
              variant={theme === t ? 'default' : 'outline'}
              onClick={() => setTheme(t)}
              aria-pressed={theme === t}
              className="capitalize"
            >
              {t}
            </Button>
          ))}
        </CardContent>
      </Card>
      {changingEmail && (
        <ChangeEmailDialog
          current={user.email}
          onClose={() => setChangingEmail(false)}
          onDone={() => {
            setChangingEmail(false);
            qc.invalidateQueries({ queryKey: ['me'] });
          }}
        />
      )}
    </>
  );
}
