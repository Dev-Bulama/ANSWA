import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Mail, Phone, X, Star, Plus, Building2, MapPin } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatMoney, timeAgo } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Input, Select, Textarea } from '@/components/ui/form';
import { Avatar, Badge, Skeleton } from '@/components/ui/misc';
import { ChannelIcon, TagPill } from './common';
import { DealDialog } from '../crm/DealDialog';

function Section({ title, children, action }) {
  return (
    <section className="border-b border-border px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function ScoreBadge({ score, reasons = [] }) {
  const tone = score >= 60 ? 'success' : score >= 30 ? 'warning' : 'secondary';
  return (
    <Badge
      variant={tone}
      title={reasons.map((r) => `+${r.points} ${r.label}`).join('\n') || 'No signals yet'}
      className="gap-1"
    >
      <Star className="size-3" aria-hidden /> {score}
    </Badge>
  );
}

export default function ContactPanel({ conv, others, open, onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canWrite = ['owner', 'admin', 'agent'].includes(workspace.role);
  const contactId = conv.contact?.id;
  const key = ['contact', workspace.id, contactId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/contacts/${contactId}`),
    enabled: Boolean(contactId),
  });
  const [note, setNote] = useState('');
  const [task, setTask] = useState('');
  const [dealOpen, setDealOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const d = q.data;

  const run = async (fn, msg) => {
    setSaving(true);
    try {
      const r = await fn();
      if (r?.contact) qc.setQueryData(key, r);
      else qc.invalidateQueries({ queryKey: key });
      if (msg) toast.success(msg);
      return true;
    } catch (err) {
      toast.error(err.message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const body = !d ? (
    <div className="space-y-3 p-4">
      <Skeleton className="h-16" />
      <Skeleton className="h-32" />
    </div>
  ) : (
    <>
      <div className="flex items-start gap-3 border-b border-border px-4 py-4">
        <Avatar name={d.contact.name || d.contact.email} className="size-11" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{d.contact.name || 'Website visitor'}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <ScoreBadge score={d.contact.leadScore} reasons={d.contact.scoreReasons} />
            <span className="text-xs capitalize text-muted-foreground">{d.contact.lifecycle}</span>
          </div>
        </div>
        <Link
          to={wsPath(workspace, `contacts/${d.contact.id}`)}
          className="text-muted-foreground hover:text-foreground"
          aria-label="Open contact"
        >
          <ExternalLink className="size-4" />
        </Link>
      </div>
      <Section title="Details">
        <dl className="space-y-1.5 text-sm">
          {d.contact.email && (
            <div className="flex items-center gap-2">
              <Mail className="size-3.5 text-muted-foreground" />
              <a href={`mailto:${d.contact.email}`} className="truncate hover:underline">
                {d.contact.email}
              </a>
            </div>
          )}
          {d.contact.phone && (
            <div className="flex items-center gap-2">
              <Phone className="size-3.5 text-muted-foreground" />
              <a href={`tel:${d.contact.phone}`} className="hover:underline">
                {d.contact.phone}
              </a>
            </div>
          )}
          {d.contact.company && (
            <div className="flex items-center gap-2">
              <Building2 className="size-3.5 text-muted-foreground" />
              {d.contact.company}
            </div>
          )}
          {d.contact.city && (
            <div className="flex items-center gap-2">
              <MapPin className="size-3.5 text-muted-foreground" />
              {d.contact.city}
            </div>
          )}
          {!d.contact.email && !d.contact.phone && (
            <p className="text-muted-foreground">No contact details yet.</p>
          )}
        </dl>
        {canWrite && (
          <div className="mt-3">
            <Select
              aria-label="Stage"
              value={d.contact.lifecycle}
              onChange={(e) =>
                run(
                  () =>
                    api.patch(`/w/${workspace.id}/contacts/${contactId}`, {
                      lifecycle: e.target.value,
                    }),
                  'Stage updated',
                )
              }
              className="h-8 text-xs"
            >
              <option value="visitor">Visitor</option>
              <option value="lead">Lead</option>
              <option value="customer">Customer</option>
            </Select>
          </div>
        )}
        {d.contact.tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1">
            {d.contact.tags.map((t) => (
              <TagPill key={t.id} tag={t} />
            ))}
          </div>
        )}
      </Section>
      <Section title={`Conversations (${others.length + 1})`}>
        <ul className="space-y-1.5 text-sm">
          {others.slice(0, 6).map((o) => (
            <li key={o.id}>
              <Link
                to={wsPath(workspace, `inbox/${o.id}`)}
                className="flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-muted"
              >
                <ChannelIcon channel={o.channel} className="text-muted-foreground" />
                <span className="capitalize">{o.status}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {timeAgo(o.lastMessageAt)}
                </span>
              </Link>
            </li>
          ))}
          {!others.length && (
            <li className="text-muted-foreground">This is the first conversation.</li>
          )}
        </ul>
      </Section>
      <Section
        title="Deals"
        action={
          canWrite && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={() => setDealOpen(true)}
            >
              <Plus className="size-3.5" /> Deal
            </Button>
          )
        }
      >
        {d.deals.length ? (
          <ul className="space-y-1.5 text-sm">
            {d.deals.map((x) => (
              <li key={x.id} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate">{x.title}</span>
                <Badge
                  variant={
                    x.stage.kind === 'won'
                      ? 'success'
                      : x.stage.kind === 'lost'
                        ? 'secondary'
                        : 'default'
                  }
                >
                  {x.stage.name}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  {formatMoney(x.value, x.currency, { compact: true })}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No deals yet.</p>
        )}
      </Section>
      <Section title="Tasks">
        <ul className="space-y-1.5 text-sm">
          {d.tasks
            .filter((t) => !t.completedAt)
            .map((t) => (
              <li key={t.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--color-primary)]"
                  aria-label={`Complete ${t.title}`}
                  onChange={() =>
                    run(
                      () => api.patch(`/w/${workspace.id}/tasks/${t.id}`, { completed: true }),
                      'Task done',
                    )
                  }
                />
                <span className="min-w-0 flex-1 truncate">{t.title}</span>
              </li>
            ))}
        </ul>
        {canWrite && (
          <form
            className="mt-2 flex gap-1.5"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                task.trim() &&
                (await run(
                  () =>
                    api.post(`/w/${workspace.id}/tasks`, {
                      title: task.trim(),
                      contactId,
                      conversationId: conv.id,
                      dueAt: new Date(Date.now() + 86400_000).toISOString(),
                    }),
                  'Task added (due tomorrow)',
                ))
              )
                setTask('');
            }}
          >
            <Input
              aria-label="New task"
              placeholder="Follow up tomorrow…"
              value={task}
              onChange={(e) => setTask(e.target.value)}
              className="h-8 text-xs"
            />
            <Button size="sm" variant="outline" type="submit" disabled={!task.trim() || saving}>
              Add
            </Button>
          </form>
        )}
      </Section>
      {canWrite && (
        <Section title="Note on contact">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                note.trim() &&
                (await run(
                  () =>
                    api.post(`/w/${workspace.id}/contacts/${contactId}/notes`, {
                      body: note.trim(),
                    }),
                  'Note saved',
                ))
              )
                setNote('');
            }}
          >
            <Textarea
              aria-label="Note"
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Visible to your team on the contact’s timeline"
              className="min-h-16 text-sm"
            />
            <Button
              size="sm"
              variant="outline"
              type="submit"
              className="mt-1.5"
              disabled={!note.trim() || saving}
            >
              Save note
            </Button>
          </form>
        </Section>
      )}
      {dealOpen && (
        <DealDialog
          open={dealOpen}
          onClose={() => setDealOpen(false)}
          initial={{ title: `${d.contact.name || 'New'} deal`, contactId, conversationId: conv.id }}
          onSaved={() => qc.invalidateQueries({ queryKey: key })}
        />
      )}
    </>
  );

  return (
    <>
      <aside
        aria-label="Contact"
        className="hidden w-80 shrink-0 overflow-y-auto border-l border-border bg-card 2xl:block"
      >
        {body}
      </aside>
      {open && (
        <div
          className="fixed inset-0 z-40 2xl:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Contact"
        >
          <div className="absolute inset-0 bg-black/30" onClick={onClose} />
          <aside
            className={cn(
              'absolute inset-y-0 right-0 w-[22rem] max-w-[92vw] overflow-y-auto border-l border-border bg-card shadow-xl',
            )}
          >
            <div className="flex justify-end p-2">
              <Button
                variant="ghost"
                size="icon"
                onClick={onClose}
                aria-label="Close contact panel"
              >
                <X />
              </Button>
            </div>
            {body}
          </aside>
        </div>
      )}
    </>
  );
}
