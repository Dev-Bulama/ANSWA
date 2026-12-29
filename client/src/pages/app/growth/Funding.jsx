/**
 * Funding Finder (D-211): grant calls and funders for NGOs and charities, with a simple tracker
 * (found → preparing → submitted → won/lost), notes and AI drafts. Optional emails to funders: FundingOutreach.jsx (D-212).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, ExternalLink, FileText, HandCoins, Plus, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { Dialog } from '@/components/ui/dialog';
import { OutreachRow, OutreachSettings } from './FundingOutreach';

const errorToast = (e) => toast.error(Object.values(e.fields ?? {})[0] ?? e.message);

const STATUS = {
  found: ['Found', 'secondary'],
  preparing: ['Preparing', 'warning'],
  submitted: ['Submitted', 'default'],
  won: ['Won', 'success'],
  lost: ['Not successful', 'danger'],
  dismissed: ['Dismissed', 'secondary'],
};
const VIEWS = [
  ['open', 'Working on'],
  ['won', 'Won'],
  ['lost', 'Not successful'],
  ['dismissed', 'Dismissed'],
];
const DRAFTS = [
  ['concept', 'Concept note'],
  ['loi', 'Letter of inquiry'],
  ['email', 'Introduction email'],
];

function daysLeft(date) {
  if (!date) return null;
  const d = Math.round((new Date(`${date}T00:00:00Z`) - new Date()) / 86_400_000);
  return d;
}

export default function Funding({ base }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [view, setView] = useState('open');
  const [kind, setKind] = useState('');
  const [adding, setAdding] = useState(false);
  const key = ['growth', workspace.id, 'funding', view, kind];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`${base}/funding?status=${view}${kind ? `&kind=${kind}` : ''}`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['growth', workspace.id, 'funding'] });
  const search = useMutation({
    mutationFn: () => api.post(`${base}/funding/search`),
    onSuccess: (r) => {
      toast.success(
        r.webSearch
          ? 'Searching for open grant calls. New ones appear here in a few minutes.'
          : 'Added funders that match your causes. Web search for open calls isn’t switched on yet.',
      );
      setTimeout(refresh, 4000);
    },
    onError: errorToast,
  });

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-96 rounded-xl" />;
  const { opportunities, counts, profile, searchReady, outreachOn } = q.data;
  const open = (counts.found ?? 0) + (counts.preparing ?? 0) + (counts.submitted ?? 0);

  return (
    <div className="space-y-4">
      <Profile base={base} profile={profile} onSaved={refresh} />
      <OutreachSettings base={base} />

      <div className="flex flex-wrap items-center gap-2">
        <Button
          onClick={() => search.mutate()}
          loading={search.isPending}
          disabled={!profile.causes.length}
        >
          <Search /> Find funding
        </Button>
        <Button variant="outline" onClick={() => setAdding(true)}>
          <Plus /> Add one
        </Button>
        <div className="ml-auto flex flex-wrap gap-2">
          <Select
            value={view}
            onChange={(e) => setView(e.target.value)}
            aria-label="Which opportunities"
            className="w-auto"
          >
            {VIEWS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
                {v === 'open' ? ` (${open})` : counts[v] ? ` (${counts[v]})` : ''}
              </option>
            ))}
          </Select>
          <Select
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            aria-label="Type"
            className="w-auto"
          >
            <option value="">Calls and funders</option>
            <option value="call">Open calls</option>
            <option value="funder">Funders to approach</option>
          </Select>
        </div>
      </div>

      {!searchReady && (
        <Alert variant="info">
          Open grant calls come from a web search the platform hasn’t switched on yet. You still get
          funders that match your causes, and you can add calls you hear about.
        </Alert>
      )}

      {opportunities.length ? (
        <div className="space-y-3">
          {opportunities.map((o) => (
            <Opportunity key={o.id} base={base} o={o} outreachOn={outreachOn} onChange={refresh} />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={HandCoins}
          title={view === 'open' ? 'No funding found yet' : 'Nothing here'}
          description={
            view === 'open'
              ? 'Choose your causes above, then click “Find funding”. We look for open grant calls and funders that support your work.'
              : 'Opportunities you mark this way appear here.'
          }
        />
      )}

      <p className="text-xs text-muted-foreground">
        Funders change their priorities often. Always read the funder’s own page and eligibility
        rules before applying. We never apply for you, and emails to funders only go out when you
        turn on “Write to funders”.
      </p>
      <AddDialog
        base={base}
        open={adding}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          setView('open');
          refresh();
        }}
      />
    </div>
  );
}

function Profile({ base, profile, onSaved }) {
  const [causes, setCauses] = useState(profile.causes);
  const [about, setAbout] = useState(profile.about);
  const save = useMutation({
    mutationFn: () => api.put(`${base}/funding/profile`, { causes, about }),
    onSuccess: () => {
      toast.success('Saved');
      onSaved();
    },
    onError: errorToast,
  });
  const toggle = (k) =>
    setCauses((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k].slice(0, 8)));
  const changed =
    causes.join() !== profile.causes.join() || about !== profile.about || profile.detected;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Funding Finder</CardTitle>
        <CardDescription>
          Grant calls and funders that support your work
          {profile.countryName ? ` in ${profile.countryName}` : ''}. Pick the causes you work on.
          {profile.detected && causes.length
            ? ' We guessed them from your website: check and save.'
            : ''}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Causes you work on">
          {profile.causeOptions.map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={causes.includes(c.key)}
              onClick={() => toggle(c.key)}
              className={`rounded-full border px-3 py-1 text-sm ${
                causes.includes(c.key)
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border hover:bg-muted'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <Field
          label="What you do, in a sentence or two"
          hint="Used in drafts. E.g. who you help, where, and one result."
        >
          {(a) => (
            <Textarea
              {...a}
              rows={2}
              value={about}
              maxLength={1500}
              onChange={(e) => setAbout(e.target.value)}
            />
          )}
        </Field>
        <Button
          variant="outline"
          onClick={() => save.mutate()}
          loading={save.isPending}
          disabled={!causes.length || !changed}
        >
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

function Opportunity({ base, o, outreachOn, onChange }) {
  const [notes, setNotes] = useState(o.notes ?? '');
  const [draft, setDraft] = useState(o.draft ?? '');
  const [open, setOpen] = useState(false);
  const update = useMutation({
    mutationFn: (patch) => api.patch(`${base}/funding/${o.id}`, patch),
    onSuccess: () => onChange(),
    onError: errorToast,
  });
  const write = useMutation({
    mutationFn: (kind) => api.post(`${base}/funding/${o.id}/draft`, { kind }),
    onSuccess: (r) => {
      setDraft(r.draft);
      setOpen(true);
      toast.success('Draft ready: edit it before you use it');
    },
    onError: errorToast,
  });
  const left = daysLeft(o.deadline);
  const [label, variant] = STATUS[o.status];
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="break-words font-medium">{o.title}</p>
            <p className="break-words text-sm text-muted-foreground">
              {o.kind === 'funder' ? 'Funder to approach' : 'Open call'}
              {o.funder && o.funder !== o.title ? ` · ${o.funder}` : ''}
              {o.amount ? ` · ${o.amount}` : ''}
            </p>
          </div>
          <Badge variant={variant} className="shrink-0">
            {label}
          </Badge>
        </div>
        {o.deadline && (
          <p
            className={`flex items-center gap-1.5 text-sm ${left != null && left <= 7 ? 'font-medium text-danger' : ''}`}
          >
            <CalendarClock className="size-4 shrink-0" aria-hidden />
            Deadline {o.deadline}
            {left != null && left >= 0 ? ` (${left === 0 ? 'today' : `${left} days left`})` : ''}
          </p>
        )}
        {o.summary && <p className="break-words text-sm">{o.summary}</p>}
        {o.how && <p className="break-words text-sm text-muted-foreground">{o.how}</p>}
        {o.reasons.some((r) => !r.startsWith('Deadline')) && (
          <div className="flex flex-wrap gap-1.5">
            {o.reasons
              .filter((r) => !r.startsWith('Deadline'))
              .map((r) => (
                <Badge key={r} variant="secondary">
                  {r}
                </Badge>
              ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {o.url && (
            <a
              href={o.url}
              target="_blank"
              rel="noopener noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              <ExternalLink /> Open
            </a>
          )}
          <Select
            value={o.status}
            onChange={(e) => update.mutate({ status: e.target.value })}
            aria-label={`Status of ${o.title}`}
            className="h-8 w-auto text-sm"
          >
            {Object.entries(STATUS).map(([v, [l]]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
          <Select
            value=""
            onChange={(e) => e.target.value && write.mutate(e.target.value)}
            aria-label={`Write a draft for ${o.title}`}
            className="h-8 w-auto text-sm"
            disabled={write.isPending}
          >
            <option value="">{write.isPending ? 'Writing…' : 'Write a draft…'}</option>
            {DRAFTS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </Select>
          <Button variant="ghost" size="sm" onClick={() => setOpen((v) => !v)}>
            <FileText /> {open ? 'Hide notes' : draft ? 'Notes & draft' : 'Notes'}
          </Button>
        </div>
        <OutreachRow base={base} o={o} enabled={outreachOn} onChange={onChange} />
        {open && (
          <div className="space-y-3">
            <Field label="Notes">
              {(a) => (
                <Textarea
                  {...a}
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  onBlur={() => notes !== (o.notes ?? '') && update.mutate({ notes })}
                />
              )}
            </Field>
            <Field label="Deadline">
              {(a) => (
                <Input
                  {...a}
                  type="date"
                  defaultValue={o.deadline ?? ''}
                  onChange={(e) => update.mutate({ deadline: e.target.value || null })}
                  className="w-auto"
                />
              )}
            </Field>
            {draft && (
              <Field
                label="Draft"
                hint="Fill in the [bracketed] parts with your real figures before sending."
              >
                {(a) => (
                  <Textarea
                    {...a}
                    rows={12}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => draft !== (o.draft ?? '') && update.mutate({ draft })}
                  />
                )}
              </Field>
            )}
            {draft && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  navigator.clipboard.writeText(draft).then(() => toast.success('Copied'))
                }
              >
                Copy draft
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AddDialog({ base, open, onClose, onAdded }) {
  const [v, setV] = useState({ title: '', funder: '', url: '', deadline: '', amount: '' });
  const set = (k) => (e) => setV((s) => ({ ...s, [k]: e.target.value }));
  const add = useMutation({
    mutationFn: () =>
      api.post(
        `${base}/funding`,
        Object.fromEntries(Object.entries(v).filter(([, x]) => x.trim())),
      ),
    onSuccess: () => {
      toast.success('Added');
      setV({ title: '', funder: '', url: '', deadline: '', amount: '' });
      onAdded();
    },
    onError: errorToast,
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a funding opportunity"
      description="A call someone shared with you, or a funder you met."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => add.mutate()}
            loading={add.isPending}
            disabled={v.title.trim().length < 3}
          >
            Add
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Title">
          {(a) => <Input {...a} value={v.title} onChange={set('title')} />}
        </Field>
        <Field label="Funder (optional)">
          {(a) => <Input {...a} value={v.funder} onChange={set('funder')} />}
        </Field>
        <Field label="Link (optional)">
          {(a) => (
            <Input {...a} type="url" value={v.url} onChange={set('url')} placeholder="https://" />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Deadline (optional)">
            {(a) => <Input {...a} type="date" value={v.deadline} onChange={set('deadline')} />}
          </Field>
          <Field label="Amount (optional)">
            {(a) => (
              <Input {...a} value={v.amount} onChange={set('amount')} placeholder="$10,000" />
            )}
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
