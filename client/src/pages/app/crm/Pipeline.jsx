import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Search, Settings2, MoreHorizontal } from 'lucide-react';
import { api } from '@/lib/api';
import { cn, formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { ErrorState, Skeleton } from '@/components/ui/misc';
import { Menu, MenuItem, MenuLabel } from '@/components/ui/menu';
import { CrmTabs } from './CrmTabs';
import { DealDialog } from './DealDialog';

const STAGE_BAR = {
  gray: 'bg-slate-400',
  red: 'bg-red-500',
  orange: 'bg-orange-500',
  amber: 'bg-amber-500',
  green: 'bg-emerald-500',
  teal: 'bg-teal-500',
  blue: 'bg-blue-500',
  violet: 'bg-violet-500',
  pink: 'bg-pink-500',
};

export default function Pipeline() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canWrite = ['owner', 'admin', 'agent'].includes(workspace.role);
  const pipes = useQuery({
    queryKey: ['pipelines', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/pipelines`),
  });
  const [pipelineId, setPipelineId] = useState(null);
  const [q, setQ] = useState('');
  const [dialog, setDialog] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [over, setOver] = useState(null);
  const pid = pipelineId ?? pipes.data?.pipelines[0]?.id;
  const key = ['board', workspace.id, pid, q];
  const board = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get(`/w/${workspace.id}/pipelines/${pid}/board${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    enabled: Boolean(pid),
    placeholderData: (p) => p,
  });

  const move = async (deal, stageId, beforeDealId = null) => {
    const stage = board.data.stages.find((s) => s.id === stageId);
    const others = stage.deals.filter((d) => d.id !== deal.id);
    const idx = beforeDealId ? others.findIndex((d) => d.id === beforeDealId) : others.length;
    const prev = others[idx - 1]?.position;
    const next = others[idx]?.position;
    const position =
      prev == null && next == null
        ? 0
        : prev == null
          ? next - 1
          : next == null
            ? prev + 1
            : (prev + next) / 2;
    // Optimistic update.
    qc.setQueryData(key, (old) => ({
      ...old,
      stages: old.stages.map((s) => {
        const without = s.deals.filter((d) => d.id !== deal.id);
        if (s.id !== stageId)
          return {
            ...s,
            deals: without,
            count: without.length,
            total: without.reduce((n, d) => n + d.value, 0),
          };
        const list = [...without];
        list.splice(idx < 0 ? list.length : idx, 0, { ...deal, stageId, position });
        return {
          ...s,
          deals: list,
          count: list.length,
          total: list.reduce((n, d) => n + d.value, 0),
        };
      }),
    }));
    try {
      await api.patch(`/w/${workspace.id}/deals/${deal.id}`, { stageId, position });
      if (deal.stageId !== stageId) toast.success(`Moved to ${stage.name}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      qc.invalidateQueries({ queryKey: ['board', workspace.id] });
    }
  };

  if (pipes.error)
    return (
      <div className="p-6">
        <ErrorState error={pipes.error} onRetry={pipes.refetch} />
      </div>
    );
  const stages = board.data?.stages ?? [];
  const open = stages.filter((s) => s.kind === 'open');
  const openTotal = open.reduce((n, s) => n + s.total, 0);
  const weighted = open.reduce((n, s) => n + (s.total * s.probability) / 100, 0);

  return (
    <div className="flex h-[calc(100dvh-4rem)] flex-col px-4 pt-6 sm:px-6 lg:pt-8">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Contacts & Leads</h1>
          <p className="text-sm text-muted-foreground">
            {formatMoney(openTotal, workspace.currency)} open ·{' '}
            {formatMoney(weighted, workspace.currency)} weighted by stage
          </p>
        </div>
        {canWrite && (
          <Button onClick={() => setDialog({ type: 'new' })}>
            <Plus className="size-4" /> New deal
          </Button>
        )}
      </div>
      <CrmTabs className="mb-4" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {pipes.data?.pipelines.length > 1 && (
          <Select
            aria-label="Pipeline"
            value={pid ?? ''}
            onChange={(e) => setPipelineId(e.target.value)}
            className="w-auto"
          >
            {pipes.data.pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label="Search deals"
            placeholder="Search deals or contacts"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9"
          />
        </div>
        <Link
          to={wsPath(workspace, 'settings/crm')}
          className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'ml-auto')}
        >
          <Settings2 className="size-4" /> Edit stages
        </Link>
      </div>
      {!board.data ? (
        <div className="flex gap-4 overflow-hidden">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-96 w-72 shrink-0 rounded-xl" />
          ))}
        </div>
      ) : (
        <div
          className="-mx-4 flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6"
          role="list"
          aria-label="Pipeline stages"
        >
          {stages.map((s) => (
            <section
              key={s.id}
              role="listitem"
              aria-label={s.name}
              className={cn(
                'flex w-72 shrink-0 flex-col rounded-xl bg-muted/50 transition-colors',
                over === s.id && 'bg-primary/10 ring-2 ring-primary/30',
              )}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOver(s.id);
              }}
              onDragLeave={() => setOver((o) => (o === s.id ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                if (dragging)
                  move(dragging, s.id, e.target.closest('[data-deal]')?.dataset.deal ?? null);
                setDragging(null);
              }}
            >
              <header className="px-3 pb-2 pt-3">
                <div
                  className={cn('mb-2 h-1 rounded-full', STAGE_BAR[s.color] ?? STAGE_BAR.gray)}
                />
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="truncate text-sm font-semibold">{s.name}</h2>
                  <span className="text-xs text-muted-foreground">{s.count}</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  {formatMoney(s.total, workspace.currency, { compact: true })}
                  {s.kind === 'open' ? ` · ${s.probability}%` : ''}
                </p>
              </header>
              <div className="min-h-24 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
                {s.deals.map((d) => (
                  <article
                    key={d.id}
                    data-deal={d.id}
                    draggable={canWrite}
                    onDragStart={(e) => {
                      setDragging(d);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => setDragging(null)}
                    className={cn(
                      'group rounded-lg border border-border bg-card p-3 shadow-xs',
                      canWrite && 'cursor-grab active:cursor-grabbing',
                      dragging?.id === d.id && 'opacity-50',
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <button
                        type="button"
                        className="min-w-0 flex-1 text-left text-sm font-medium hover:underline"
                        onClick={() => setDialog({ type: 'edit', deal: d })}
                        disabled={!canWrite}
                      >
                        {d.title}
                      </button>
                      {canWrite && (
                        <Menu
                          label={`Move ${d.title}`}
                          trigger={({ toggle, ...aria }) => (
                            <button
                              type="button"
                              onClick={toggle}
                              {...aria}
                              aria-label={`Move ${d.title}`}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <MoreHorizontal className="size-4" />
                            </button>
                          )}
                        >
                          <MenuLabel>Move to</MenuLabel>
                          {stages
                            .filter((x) => x.id !== s.id)
                            .map((x) => (
                              <MenuItem key={x.id} onClick={() => move(d, x.id)}>
                                {x.name}
                              </MenuItem>
                            ))}
                        </Menu>
                      )}
                    </div>
                    <p className="mt-1 text-sm font-semibold">{formatMoney(d.value, d.currency)}</p>
                    {d.contact && (
                      <Link
                        to={wsPath(workspace, `contacts/${d.contact.id}`)}
                        className="mt-1 block truncate text-xs text-muted-foreground hover:text-foreground"
                      >
                        {d.contact.name || d.contact.email || d.contact.phone}
                      </Link>
                    )}
                    {d.expectedCloseAt && s.kind === 'open' && (
                      <p
                        className={cn(
                          'mt-1 text-[11px]',
                          new Date(d.expectedCloseAt) < new Date()
                            ? 'text-danger'
                            : 'text-muted-foreground',
                        )}
                      >
                        Close by {new Date(d.expectedCloseAt).toLocaleDateString()}
                      </p>
                    )}
                  </article>
                ))}
                {!s.deals.length && (
                  <p className="px-1 py-4 text-center text-xs text-muted-foreground">
                    {canWrite ? 'Drag deals here' : 'No deals'}
                  </p>
                )}
              </div>
            </section>
          ))}
        </div>
      )}
      {dialog?.type === 'new' && (
        <DealDialog
          open
          onClose={() => setDialog(null)}
          initial={{ stageId: stages[0]?.id }}
          onSaved={() => qc.invalidateQueries({ queryKey: ['board', workspace.id] })}
        />
      )}
      {dialog?.type === 'edit' && (
        <DealDialog
          open
          onClose={() => setDialog(null)}
          deal={dialog.deal}
          onSaved={() => qc.invalidateQueries({ queryKey: ['board', workspace.id] })}
        />
      )}
    </div>
  );
}
