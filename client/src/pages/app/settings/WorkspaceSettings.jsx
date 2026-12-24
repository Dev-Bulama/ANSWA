import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { titleCase } from '@/lib/utils';
import { useForm } from '@/hooks/useForm';
import { useWorkspace } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, Input, Select } from '@/components/ui/form';
import { Button, buttonVariants } from '@/components/ui/button';
import { Alert } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';

const TIMEZONES = [
  'Africa/Lagos',
  'Africa/Accra',
  'Africa/Nairobi',
  'Africa/Johannesburg',
  'Europe/London',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'UTC',
];

const RETENTION = [
  ['', 'Keep everything'],
  ['30', '30 days'],
  ['90', '90 days'],
  ['180', '6 months'],
  ['365', '1 year'],
  ['730', '2 years'],
];

/** Auto-delete old conversations and calls (D-076). */
function RetentionCard({ workspace }) {
  const q = useQuery({
    queryKey: ['privacy', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/privacy`),
  });
  const [value, setValue] = useState(null);
  const [saving, setSaving] = useState(false);
  const current = value ?? (q.data ? String(q.data.retentionDays ?? '') : '');
  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/w/${workspace.id}/privacy`, {
        retentionDays: current ? Number(current) : null,
      });
      toast.success('Data retention saved');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Data retention</CardTitle>
        <CardDescription>
          Automatically delete conversations (with their messages and files) and call recordings and
          transcripts after a period without activity. Contacts, orders and bookings are kept.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-3">
        <Field label="Delete after" className="w-56">
          {(p) => (
            <Select
              {...p}
              value={current}
              onChange={(e) => setValue(e.target.value)}
              disabled={!q.data}
            >
              {RETENTION.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Button variant="outline" onClick={save} loading={saving} disabled={!q.data}>
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

export default function WorkspaceSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const canEdit = ['owner', 'admin'].includes(workspace.role);
  const { data: meta } = useQuery({
    queryKey: ['ws-meta'],
    queryFn: () => api.get('/workspaces/meta'),
    staleTime: Infinity,
  });
  const form = useForm(
    {
      name: workspace.name,
      industry: workspace.industry ?? '',
      country: workspace.country,
      currency: workspace.currency,
      timezone: workspace.timezone,
      websiteUrl: workspace.websiteUrl ?? '',
    },
    (v) => api.patch(`/w/${workspace.id}`, { ...v, industry: v.industry || null }),
    {
      successMessage: 'Business profile saved',
      onSuccess: () => {
        qc.invalidateQueries({ queryKey: ['me'] });
        qc.invalidateQueries({ queryKey: ['overview', workspace.id] });
      },
    },
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const del = async () => {
    setDeleting(true);
    try {
      await api.del(`/w/${workspace.id}`, { confirm: confirmText });
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast.success('Workspace deleted');
      navigate('/app');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Card>
        <form onSubmit={form.onSubmit} noValidate>
          <CardHeader>
            <CardTitle>Business profile</CardTitle>
            <CardDescription>
              Your AI uses these details when it talks to customers. Country sets your default
              currency, timezone and channels.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {!canEdit && (
              <Alert className="sm:col-span-2">
                Only owners and admins can change these settings.
              </Alert>
            )}
            <Field label="Business name" error={form.errors.name} className="sm:col-span-2">
              {(a) => <Input {...a} {...form.bind('name')} disabled={!canEdit} />}
            </Field>
            <Field
              label="Website"
              error={form.errors.websiteUrl}
              hint="Your AI will learn from this site (in the next step of setup)."
              className="sm:col-span-2"
            >
              {(a) => (
                <Input
                  {...a}
                  {...form.bind('websiteUrl')}
                  type="url"
                  placeholder="https://yourbusiness.com"
                  disabled={!canEdit}
                />
              )}
            </Field>
            <Field label="Industry" error={form.errors.industry}>
              {(a) => (
                <Select {...a} {...form.bind('industry')} disabled={!canEdit}>
                  <option value="">Choose…</option>
                  {(meta?.industries ?? []).map((i) => (
                    <option key={i} value={i}>
                      {meta?.industryLabels?.[i] ?? titleCase(i.replace(/_/g, ' '))}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Country" error={form.errors.country}>
              {(a) => (
                <Select {...a} {...form.bind('country')} disabled={!canEdit}>
                  {(meta?.countries ?? [{ code: workspace.country, name: workspace.country }]).map(
                    (c) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ),
                  )}
                </Select>
              )}
            </Field>
            <Field label="Currency" error={form.errors.currency}>
              {(a) => (
                <Select {...a} {...form.bind('currency')} disabled={!canEdit}>
                  <option value="NGN">Nigerian Naira (₦)</option>
                  <option value="USD">US Dollar ($)</option>
                </Select>
              )}
            </Field>
            <Field label="Timezone" error={form.errors.timezone}>
              {(a) => (
                <Select {...a} {...form.bind('timezone')} disabled={!canEdit}>
                  {[...new Set([workspace.timezone, ...TIMEZONES])].map((t) => (
                    <option key={t} value={t}>
                      {t.replace('_', ' ')}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </CardContent>
          {canEdit && (
            <CardFooter>
              <Button type="submit" loading={form.submitting}>
                Save changes
              </Button>
            </CardFooter>
          )}
        </form>
      </Card>

      {['owner', 'admin'].includes(workspace.role) && <RetentionCard workspace={workspace} />}
      {workspace.role === 'owner' && (
        <Card className="border-danger/30">
          <CardHeader>
            <CardTitle>Your data</CardTitle>
            <CardDescription>
              Download everything in {workspace.name} as a file. Deleting the workspace permanently
              removes its conversations, contacts and settings for everyone; this can’t be undone.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap gap-2">
              <a
                href={`/api/w/${workspace.id}/export`}
                className={buttonVariants({ variant: 'outline' })}
              >
                Download all data
              </a>
              <Button variant="destructive" onClick={() => setConfirmOpen(true)}>
                Delete workspace
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={del}
        loading={deleting}
        destructive
        title="Delete this workspace?"
        confirmLabel="Delete forever"
        description={`Type "${workspace.name}" to confirm.`}
      >
        <Input
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          aria-label="Workspace name"
        />
      </ConfirmDialog>
    </>
  );
}
