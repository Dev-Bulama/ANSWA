import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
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
import { Avatar } from '@/components/ui/misc';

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
  return (
    <>
      <Card>
        <form onSubmit={form.onSubmit} noValidate>
          <CardHeader>
            <CardTitle>My profile</CardTitle>
            <CardDescription>How you appear to your team.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3">
              <Avatar name={form.values.name} className="h-12 w-12 text-base" />
              <div>
                <p className="font-medium">{user.email}</p>
                <p className="text-xs text-muted-foreground">
                  {user.emailVerified ? 'Email confirmed' : 'Email not confirmed yet'}
                </p>
              </div>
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
    </>
  );
}
