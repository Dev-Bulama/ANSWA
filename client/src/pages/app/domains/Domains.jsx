import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Globe, Mail, Server, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/form';
import { Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

const PERKS = [
  [
    Globe,
    'Search and buy a domain',
    'Find a name like yourbusiness.com.ng or .com and pay in your currency.',
  ],
  [
    Server,
    'Hosting set up for you',
    'Your website, chat widget and business email connected automatically.',
  ],
  [
    Mail,
    'Email that just works',
    'We add the DNS records for you, so there is nothing to copy and paste.',
  ],
  [
    ShieldCheck,
    'Renewals you won’t forget',
    'Reminders by email and WhatsApp before anything expires.',
  ],
];

/** Domains & Hosting (Phase 11): coming soon, with a per-business waitlist (D-112). */
export default function Domains() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['waitlist', workspace.id, 'domains'];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/waitlist/domains`),
  });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const join = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/w/${workspace.id}/waitlist/domains`, { note: note.trim() || null });
      toast.success('You’re on the list. We’ll email you the day it opens.');
      qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Domains & Hosting"
        description="Buy a web address and hosting for your business without leaving the dashboard."
        actions={<Badge>Coming soon</Badge>}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {PERKS.map(([Icon, title, text]) => (
          <div key={title} className="flex gap-3 rounded-xl border bg-card p-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Icon className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block font-medium">{title}</span>
              <span className="block text-sm text-muted-foreground">{text}</span>
            </span>
          </div>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Be first in line</CardTitle>
          <CardDescription>
            {q.data?.message ||
              'Join the waitlist and we’ll email you the day it opens, with an early-bird discount.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {q.isLoading ? (
            <Skeleton className="h-20" />
          ) : q.data.joined ? (
            <p className="flex items-center gap-2 text-sm font-medium text-success">
              <CheckCircle2 className="size-4" /> You’re on the waitlist. We’ll be in touch.
            </p>
          ) : (
            <form onSubmit={join} className="space-y-3">
              <Field label="The domain you’d like" optional hint="For example mybusiness.com.ng">
                {(a) => (
                  <Textarea
                    {...a}
                    rows={2}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={500}
                  />
                )}
              </Field>
              <Button type="submit" disabled={busy}>
                Join the waitlist
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
      <p className="text-sm text-muted-foreground">
        Already have a domain?{' '}
        <Link className="underline" to={wsPath(workspace, 'email')}>
          Set up business email on it
        </Link>{' '}
        or{' '}
        <Link className="underline" to={wsPath(workspace, 'channels')}>
          add the chat widget to your website
        </Link>
        .
      </p>
    </div>
  );
}
