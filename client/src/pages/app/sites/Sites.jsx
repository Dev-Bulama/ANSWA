import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, ExternalLink, LayoutTemplate, Plus, Sparkles } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { copyText } from '@/pages/app/channels/common';
import StorefrontCard from '@/pages/app/commerce/StorefrontCard';

export const KIND_LABELS = {
  website: 'Business website',
  sales: 'Sales page (one product or offer)',
  event: 'Event or launch',
  service: 'Service with a booking or quote form',
};

/** Website & sales pages (D-180): list, then the editor. */
export default function Sites() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['site-pages', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/sites/pages`),
  });
  return (
    <div>
      <PageHeader
        title="Website builder"
        description="A website or sales page in minutes. Buttons open WhatsApp, chat, your shop or bookings, and forms land in Contacts."
        actions={
          canManage && (
            <Button onClick={() => setOpen(true)}>
              <Plus className="size-4" /> New page
            </Button>
          )
        }
      />
      <div className="mb-4">
        <StorefrontCard />
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : !q.data.pages.length ? (
        <Card>
          <EmptyState
            icon={LayoutTemplate}
            title="No pages yet"
            description="Tell us what the page is for and the assistant writes it from your business details, products and services. You can change every word."
            action={
              canManage && (
                <Button onClick={() => setOpen(true)}>
                  <Sparkles className="size-4" /> Write my first page
                </Button>
              )
            }
            className="border-0"
          />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {q.data.pages.map((p) => (
            <Card key={p.id} className="flex min-w-0 flex-col gap-3 p-4">
              <div className="flex min-w-0 items-start justify-between gap-2">
                <Link
                  to={wsPath(workspace, `sites/${p.id}`)}
                  className="min-w-0 truncate font-semibold hover:underline"
                >
                  {p.title}
                </Link>
                <Badge variant={p.status === 'published' ? 'success' : 'secondary'}>
                  {p.status === 'published' ? 'Live' : 'Draft'}
                </Badge>
              </div>
              <p className="truncate text-sm text-muted-foreground">
                {p.url.replace(/^https?:\/\//, '')}
              </p>
              <div className="flex gap-4 text-sm">
                <span>
                  <b>{formatNumber(p.views)}</b>{' '}
                  <span className="text-muted-foreground">views</span>
                </span>
                <span>
                  <b>{formatNumber(p.leads)}</b>{' '}
                  <span className="text-muted-foreground">leads</span>
                </span>
              </div>
              <p className="text-xs text-muted-foreground">Updated {formatDate(p.updatedAt)}</p>
              <div className="mt-auto flex flex-wrap gap-2">
                <Link
                  to={wsPath(workspace, `sites/${p.id}`)}
                  className="inline-flex h-8 items-center rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground"
                >
                  Edit
                </Link>
                {p.status === 'published' && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => copyText(p.url, 'Link copied')}
                    >
                      <Copy className="size-4" /> Copy link
                    </Button>
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-input px-3 text-xs font-medium"
                    >
                      <ExternalLink className="size-4" /> Open
                    </a>
                  </>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      <NewPageDialog open={open} onClose={() => setOpen(false)} />
    </div>
  );
}

function NewPageDialog({ open, onClose }) {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState('website');
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async (draft) => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/sites/pages`, {
        title: title.trim() || workspace.name,
        kind,
        brief: brief.trim() || undefined,
        draft,
      });
      toast.success(draft ? 'Your page is written. Check it and publish.' : 'Page created');
      navigate(wsPath(workspace, `sites/${r.page.id}`));
    } catch (e) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New page"
      description="The assistant writes a first version from your business details. Nothing goes live until you publish."
      footer={
        <>
          <Button variant="outline" disabled={busy} onClick={() => create(false)}>
            Start blank
          </Button>
          <Button loading={busy} onClick={() => create(true)}>
            <Sparkles className="size-4" /> Write it for me
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Page name">
          {(p) => (
            <Input
              {...p}
              placeholder={workspace.name}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
        </Field>
        <Field label="What kind of page?">
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => setKind(e.target.value)}>
              {Object.entries(KIND_LABELS).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="What should it say?"
          optional
          hint="E.g. “Weekend sale: 30% off all shoes, delivery in Lagos within 24 hours.”"
        >
          {(p) => (
            <Textarea {...p} rows={3} value={brief} onChange={(e) => setBrief(e.target.value)} />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
