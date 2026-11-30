import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Download,
  MoreHorizontal,
  Plus,
  Search,
  Upload,
  Users,
  Copy,
  Bookmark,
} from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, EmptyState, ErrorState, PageHeader } from '@/components/ui/misc';
import { Table, THead, TBody, TR, TH, TD, TableSkeleton, Pagination } from '@/components/ui/table';
import { Dialog } from '@/components/ui/dialog';
import { Menu, MenuItem } from '@/components/ui/menu';
import { CrmTabs } from './CrmTabs';
import { ImportDialog } from './ImportDialog';
import { ChannelIcon, TagPill } from '../inbox/common';
import { ScoreBadge } from '../inbox/ContactPanel';

function AddContactDialog({ open, onClose }) {
  const { workspace } = useWorkspace();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [v, setV] = useState({ name: '', email: '', phone: '', company: '', lifecycle: 'lead' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErrors({});
    setError(null);
    try {
      const body = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== ''));
      const r = await api.post(`/w/${workspace.id}/contacts`, body);
      qc.invalidateQueries({ queryKey: ['contacts', workspace.id] });
      toast.success('Contact added');
      navigate(wsPath(workspace, `contacts/${r.contact.id}`));
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setError(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a contact"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="add-contact" loading={saving}>
            Add contact
          </Button>
        </>
      }
    >
      <form id="add-contact" onSubmit={save} className="space-y-4" noValidate>
        {error && (
          <Alert
            variant={error.code === 'DUPLICATE_CONTACT' ? 'warning' : 'danger'}
            title={error.message}
          >
            {error.details?.existingId && (
              <Link
                className="font-medium underline"
                to={wsPath(workspace, `contacts/${error.details.existingId}`)}
              >
                Open the existing contact
              </Link>
            )}
          </Alert>
        )}
        <Field label="Name" error={errors.name}>
          {(a) => (
            <Input
              {...a}
              autoFocus
              value={v.name}
              onChange={(e) => setV({ ...v, name: e.target.value })}
            />
          )}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email" optional error={errors.email}>
            {(a) => (
              <Input
                {...a}
                type="email"
                value={v.email}
                onChange={(e) => setV({ ...v, email: e.target.value })}
              />
            )}
          </Field>
          <Field label="Phone" optional error={errors.phone}>
            {(a) => (
              <Input
                {...a}
                type="tel"
                value={v.phone}
                onChange={(e) => setV({ ...v, phone: e.target.value })}
                placeholder="0803 000 0000"
              />
            )}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Company" optional error={errors.company}>
            {(a) => (
              <Input
                {...a}
                value={v.company}
                onChange={(e) => setV({ ...v, company: e.target.value })}
              />
            )}
          </Field>
          <Field label="Stage">
            {(a) => (
              <Select
                {...a}
                value={v.lifecycle}
                onChange={(e) => setV({ ...v, lifecycle: e.target.value })}
              >
                <option value="visitor">Visitor</option>
                <option value="lead">Lead</option>
                <option value="customer">Customer</option>
              </Select>
            )}
          </Field>
        </div>
      </form>
    </Dialog>
  );
}

function SaveSegmentDialog({ open, onClose, filters }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post(`/w/${workspace.id}/segments`, { name, filters });
      qc.invalidateQueries({ queryKey: ['segments', workspace.id] });
      toast.success('Segment saved');
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title="Save as segment"
      description="Segments stay up to date as contacts change. Use them for campaigns later."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="seg-form" loading={saving} disabled={!name.trim()}>
            Save
          </Button>
        </>
      }
    >
      <form id="seg-form" onSubmit={save}>
        <Field label="Segment name">
          {(a) => (
            <Input
              {...a}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Hot leads in Lagos"
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export default function Contacts() {
  const { workspace } = useWorkspace();
  const canWrite = ['owner', 'admin', 'agent'].includes(workspace.role);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [dialog, setDialog] = useState(null);
  const f = {
    lifecycle: params.get('lifecycle') ?? '',
    tags: params.get('tags') ?? '',
    segment: params.get('segment') ?? '',
    sort: params.get('sort') ?? 'recent',
    page: Number(params.get('page') ?? 1),
    q: params.get('q') ?? '',
  };
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    if (!('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  };
  useEffect(() => {
    const t = setTimeout(() => q !== f.q && set({ q }), 300);
    return () => clearTimeout(t);
  });
  const qs = new URLSearchParams(
    Object.entries({ ...f, per: 25 }).filter(([, v]) => v !== '' && v != null),
  ).toString();
  const list = useQuery({
    queryKey: ['contacts', workspace.id, qs],
    queryFn: () => api.get(`/w/${workspace.id}/contacts?${qs}`),
    placeholderData: (p) => p,
  });
  const tags = useQuery({
    queryKey: ['tags', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/tags`),
  });
  const segments = useQuery({
    queryKey: ['segments', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/segments`),
  });
  const filtersActive = Boolean(f.lifecycle || f.tags || f.q);
  const exportQs = new URLSearchParams(
    Object.entries({ lifecycle: f.lifecycle, tags: f.tags, segment: f.segment, q: f.q }).filter(
      ([, v]) => v,
    ),
  ).toString();

  return (
    <div>
      <PageHeader
        title="Contacts & Leads"
        description="Everyone who has chatted, called or bought from you, de-duplicated by phone and email."
        actions={
          canWrite && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setDialog('add')}>
                <Plus className="size-4" /> Add contact
              </Button>
              <Button variant="outline" onClick={() => setDialog('import')}>
                <Upload className="size-4" /> Import
              </Button>
              <Menu
                label="More"
                trigger={({ toggle, ...aria }) => (
                  <Button
                    variant="outline"
                    size="icon"
                    onClick={toggle}
                    {...aria}
                    aria-label="More actions"
                  >
                    <MoreHorizontal />
                  </Button>
                )}
              >
                <MenuItem
                  as="a"
                  href={`/api/w/${workspace.id}/contacts/export.csv${exportQs ? `?${exportQs}` : ''}`}
                >
                  <Download /> Export CSV
                </MenuItem>
                <MenuItem as={Link} to={wsPath(workspace, 'contacts/duplicates')}>
                  <Copy /> Find duplicates
                </MenuItem>
                <MenuItem disabled={!filtersActive} onClick={() => setDialog('segment')}>
                  <Bookmark /> Save filters as segment
                </MenuItem>
              </Menu>
            </div>
          )
        }
      />
      <CrmTabs />
      <div className="mb-4 flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label="Search contacts"
            placeholder="Search name, email, phone or company"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9"
          />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Select
            aria-label="Segment"
            value={f.segment}
            onChange={(e) => set({ segment: e.target.value })}
            className="sm:w-44"
          >
            <option value="">All contacts</option>
            {(segments.data?.segments ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.count})
              </option>
            ))}
          </Select>
          <Select
            aria-label="Stage"
            value={f.lifecycle}
            onChange={(e) => set({ lifecycle: e.target.value })}
            className="sm:w-36"
          >
            <option value="">Any stage</option>
            <option value="visitor">Visitors</option>
            <option value="lead">Leads</option>
            <option value="customer">Customers</option>
          </Select>
          <Select
            aria-label="Tag"
            value={f.tags}
            onChange={(e) => set({ tags: e.target.value })}
            className="sm:w-36"
          >
            <option value="">Any tag</option>
            {(tags.data?.tags ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Sort"
            value={f.sort}
            onChange={(e) => set({ sort: e.target.value === 'recent' ? '' : e.target.value })}
            className="sm:w-40"
          >
            <option value="recent">Recently active</option>
            <option value="score">Lead score</option>
            <option value="created">Newest</option>
            <option value="name">Name A–Z</option>
          </Select>
        </div>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : list.isLoading ? (
        <TableSkeleton rows={8} cols={5} />
      ) : !list.data.contacts.length ? (
        <EmptyState
          icon={Users}
          title={filtersActive || f.segment ? 'No contacts match' : 'No contacts yet'}
          description={
            filtersActive || f.segment
              ? 'Try clearing a filter.'
              : 'Contacts appear automatically when people chat with your assistant. You can also add or import them.'
          }
          action={
            !filtersActive &&
            canWrite && (
              <Button onClick={() => setDialog('import')}>
                <Upload className="size-4" /> Import a CSV
              </Button>
            )
          }
        />
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <THead>
                <TR>
                  <TH>Name</TH>
                  <TH>Contact</TH>
                  <TH>Stage</TH>
                  <TH>Score</TH>
                  <TH className="hidden lg:table-cell">Tags</TH>
                  <TH>Last seen</TH>
                </TR>
              </THead>
              <TBody>
                {list.data.contacts.map((c) => (
                  <TR key={c.id} className="cursor-pointer hover:bg-muted/40">
                    <TD className="max-w-56">
                      <Link
                        to={wsPath(workspace, `contacts/${c.id}`)}
                        className="block truncate font-medium hover:underline"
                      >
                        {c.name || c.email || c.phone || 'Website visitor'}
                      </Link>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        {c.channels.map((ch) => (
                          <ChannelIcon key={ch} channel={ch} />
                        ))}
                        {c.company}
                      </span>
                    </TD>
                    <TD className="max-w-56 text-sm">
                      <span className="block truncate">{c.email}</span>
                      <span className="block truncate text-muted-foreground">{c.phone}</span>
                    </TD>
                    <TD className="capitalize">{c.lifecycle}</TD>
                    <TD>
                      <ScoreBadge score={c.leadScore} reasons={c.scoreReasons} />
                    </TD>
                    <TD className="hidden max-w-48 lg:table-cell">
                      <div className="flex flex-wrap gap-1">
                        {c.tags.slice(0, 3).map((t) => (
                          <TagPill key={t.id} tag={t} />
                        ))}
                      </div>
                    </TD>
                    <TD className="whitespace-nowrap text-sm text-muted-foreground">
                      {c.lastSeenAt ? timeAgo(c.lastSeenAt) : '—'}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
          <ul className="space-y-2 md:hidden">
            {list.data.contacts.map((c) => (
              <li key={c.id}>
                <Link
                  to={wsPath(workspace, `contacts/${c.id}`)}
                  className="block rounded-xl border border-border bg-card p-3"
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {c.name || c.email || c.phone || 'Website visitor'}
                    </span>
                    <ScoreBadge score={c.leadScore} reasons={c.scoreReasons} />
                  </div>
                  <p className="mt-0.5 truncate text-sm text-muted-foreground">
                    {[c.phone, c.email].filter(Boolean).join(' · ') || 'No contact details'}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                    <span className="capitalize">{c.lifecycle}</span>
                    {c.tags.slice(0, 2).map((t) => (
                      <TagPill key={t.id} tag={t} />
                    ))}
                    <span className="ml-auto">{c.lastSeenAt ? timeAgo(c.lastSeenAt) : ''}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
          <Pagination
            page={list.data.page}
            per={list.data.per}
            total={list.data.total}
            onPage={(p) => set({ page: String(p) })}
          />
        </>
      )}
      {dialog === 'add' && <AddContactDialog open onClose={() => setDialog(null)} />}
      {dialog === 'import' && <ImportDialog open onClose={() => setDialog(null)} />}
      {dialog === 'segment' && (
        <SaveSegmentDialog
          open
          onClose={() => setDialog(null)}
          filters={Object.fromEntries(
            Object.entries({
              q: f.q,
              lifecycle: f.lifecycle,
              tags: f.tags ? [f.tags] : undefined,
            }).filter(([, v]) => v),
          )}
        />
      )}
    </div>
  );
}
