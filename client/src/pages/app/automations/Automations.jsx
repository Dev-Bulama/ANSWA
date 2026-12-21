import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CalendarPlus,
  CalendarX,
  CheckCircle2,
  Circle,
  Crown,
  FileText,
  Heart,
  PhoneCall,
  RefreshCw,
  Settings2,
  Undo2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

const ICONS = {
  thank_you: Heart,
  reorder: RefreshCw,
  win_back: Undo2,
  rebook: CalendarPlus,
  no_show: CalendarX,
  quote_nudge: FileText,
  vip_tag: Crown,
  lead_task: PhoneCall,
};

const GROUPS = [
  ['sell', 'Sell more'],
  ['keep', 'Keep customers coming back'],
  ['team', 'Help your team'],
];

const VAR_LABELS = {
  first_name: 'First name',
  business: 'Business name',
  shop_link: 'Shop link',
  booking_link: 'Booking link',
  product: 'Product',
  service: 'Service',
  coupon: 'Discount code',
  quote_number: 'Quote number',
  quote_link: 'Quote link',
};

/** Ready-made automations (D-182): switch a recipe on, fill in a few blanks. */
export default function Automations() {
  const { workspace } = useWorkspace();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const qc = useQueryClient();
  const key = ['automations', workspace.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get(`/w/${workspace.id}/automations`) });
  const [editing, setEditing] = useState(null);

  async function save(recipe, body) {
    const r = await api.put(`/w/${workspace.id}/automations/${recipe}`, body);
    qc.invalidateQueries({ queryKey: key });
    return r.automation;
  }

  async function toggle(a, enabled) {
    try {
      await save(a.key, { enabled });
      toast.success(enabled ? `“${a.title}” is on` : `“${a.title}” is off`);
    } catch (err) {
      toast.error(err.message);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Automations"
        description="Ready-made follow-ups that run on their own. Switch one on, check the message, done."
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isLoading ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      ) : (
        <>
          {GROUPS.map(([group, label]) => (
            <section key={group} className="space-y-3">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
                {label}
              </h2>
              <div className="grid min-w-0 gap-4 md:grid-cols-2">
                {q.data.automations
                  .filter((a) => a.group === group)
                  .map((a) => (
                    <RecipeCard
                      key={a.key}
                      a={a}
                      canManage={canManage}
                      onToggle={(v) => toggle(a, v)}
                      onEdit={() => setEditing(a.key)}
                    />
                  ))}
              </div>
            </section>
          ))}
          <BuiltIns items={q.data.builtIns} workspace={workspace} />
        </>
      )}
      {editing && q.data && (
        <RecipeDialog
          a={q.data.automations.find((x) => x.key === editing)}
          templates={q.data.templates}
          currency={q.data.currency}
          canManage={canManage}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function RecipeCard({ a, canManage, onToggle, onEdit }) {
  const Icon = ICONS[a.key] ?? Settings2;
  const { done, skipped, waiting } = a.stats;
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-4" data-testid={`automation-${a.key}`}>
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">{a.title}</h3>
          <p className="text-sm text-muted-foreground">{a.blurb}</p>
        </div>
        <Switch
          checked={a.enabled}
          disabled={!canManage}
          onChange={onToggle}
          label={`${a.enabled ? 'Turn off' : 'Turn on'}: ${a.title}`}
        />
      </div>
      {a.needs && (
        <p className="flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {a.needs}
        </p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {a.enabled ? (
            <Badge variant="success" className="mr-2">
              On
            </Badge>
          ) : null}
          {formatNumber(done)} done · {formatNumber(waiting)} waiting
          {skipped ? ` · ${formatNumber(skipped)} skipped` : ''}
        </p>
        <Button size="sm" variant="outline" onClick={onEdit}>
          <Settings2 className="size-4" /> {canManage ? 'Set up' : 'View'}
        </Button>
      </div>
    </Card>
  );
}

function BuiltIns({ items, workspace }) {
  return (
    <section className="space-y-3">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">
        Already built in
      </h2>
      <Card className="divide-y divide-border">
        {items.map((b) => (
          <div key={b.key} className="flex min-w-0 items-center gap-3 p-3">
            {b.enabled ? (
              <CheckCircle2 className="size-5 shrink-0 text-success" aria-label="On" />
            ) : (
              <Circle className="size-5 shrink-0 text-muted-foreground" aria-label="Off" />
            )}
            <span className="min-w-0 flex-1 text-sm">{b.title}</span>
            <Link
              to={wsPath(workspace, b.path)}
              className="shrink-0 text-sm font-medium text-primary hover:underline"
            >
              {b.enabled ? 'Settings' : 'Turn on'}
            </Link>
          </div>
        ))}
      </Card>
    </section>
  );
}

function RecipeDialog({ a, templates, currency, canManage, onSave, onClose }) {
  const { workspace } = useWorkspace();
  const [form, setForm] = useState(a.settings);
  const [enabled, setEnabled] = useState(a.enabled);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const messageRef = useRef(null);
  const runs = useQuery({
    queryKey: ['automation-runs', workspace.id, a.key],
    queryFn: () => api.get(`/w/${workspace.id}/automations/${a.key}/runs`),
  });
  useEffect(() => {
    setForm(a.settings);
  }, [a.settings]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  function insertVar(v) {
    const el = messageRef.current;
    const token = `{{${v}}}`;
    const text = form.message ?? '';
    const at = el?.selectionStart ?? text.length;
    set('message', text.slice(0, at) + token + text.slice(el?.selectionEnd ?? at));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  }

  async function submit() {
    setBusy(true);
    setErrors({});
    try {
      await onSave(a.key, { enabled, settings: form });
      toast.success('Saved');
      onClose();
    } catch (err) {
      const list = err.details ?? [];
      setErrors(Object.fromEntries(list.map((d) => [d.path, d.message])));
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={a.title}
      description={a.blurb}
      size="lg"
      footer={
        canManage ? (
          <>
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={submit} disabled={busy}>
              Save
            </Button>
          </>
        ) : (
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        )
      }
    >
      <fieldset disabled={!canManage} className="min-w-0 space-y-4">
        <label className="flex items-center gap-3 text-sm font-medium">
          <Switch checked={enabled} onChange={setEnabled} label="Automation on" />
          <span>{enabled ? 'On' : 'Off'}</span>
        </label>
        {a.fields.map((f) => (
          <FieldFor
            key={f.key}
            f={f}
            value={form[f.key]}
            error={errors[f.key]}
            onChange={(v) => set(f.key, v)}
            currency={currency}
            templates={templates}
            messageRef={messageRef}
          />
        ))}
        {a.vars.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Insert:</span>
            {a.vars.map((v) => (
              <button
                key={v}
                type="button"
                className="rounded-full border border-border px-2 py-0.5 text-xs hover:bg-muted"
                onClick={() => insertVar(v)}
              >
                {VAR_LABELS[v] ?? v}
              </button>
            ))}
          </div>
        )}
        {a.purpose === 'marketing' && (
          <p className="text-xs text-muted-foreground">
            This is a marketing message: it only goes to customers who agreed to hear from you, and
            never during quiet hours.
          </p>
        )}
      </fieldset>
      <div className="mt-6 space-y-2">
        <h3 className="text-sm font-semibold">Recent</h3>
        {runs.isLoading ? (
          <Skeleton className="h-16" />
        ) : !runs.data?.runs.length ? (
          <p className="text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {runs.data.runs.slice(0, 10).map((r, i) => (
              <li key={i} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 p-2">
                <RunStatus status={r.status} />
                <span className="min-w-0 flex-1 truncate">
                  {r.contact ? (
                    <Link
                      className="hover:underline"
                      to={wsPath(workspace, `contacts/${r.contact.id}`)}
                    >
                      {r.contact.name}
                    </Link>
                  ) : (
                    'Customer'
                  )}
                  {r.channel ? ` · ${r.channel}` : ''}
                  {r.status === 'skipped' && r.reason ? (
                    <span className="text-muted-foreground"> · {r.reason}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {formatDate(r.doneAt ?? r.runAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

function RunStatus({ status }) {
  const map = {
    done: ['success', 'Sent'],
    waiting: ['secondary', 'Waiting'],
    skipped: ['secondary', 'Skipped'],
    failed: ['danger', 'Failed'],
  };
  const [variant, label] = map[status] ?? ['secondary', status];
  return <Badge variant={variant}>{label}</Badge>;
}

function FieldFor({ f, value, error, onChange, currency, templates, messageRef }) {
  if (f.type === 'message')
    return (
      <Field label={f.label} hint={f.hint} error={error}>
        {(p) => (
          <Textarea
            {...p}
            ref={messageRef}
            rows={4}
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </Field>
    );
  if (f.type === 'template')
    return (
      <Field
        label={f.label}
        hint={templates.length ? f.hint : 'You have no approved WhatsApp templates yet.'}
      >
        {(p) => (
          <Select
            {...p}
            value={value ?? ''}
            disabled={!templates.length}
            onChange={(e) => onChange(e.target.value || null)}
          >
            <option value="">None</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.language})
              </option>
            ))}
          </Select>
        )}
      </Field>
    );
  if (f.type === 'number' || f.type === 'money')
    return (
      <Field
        label={f.type === 'money' ? `${f.label} (${currency})` : f.label}
        hint={f.hint}
        error={error}
      >
        {(p) => (
          <div className="flex max-w-xs items-center gap-2">
            <Input
              {...p}
              type="number"
              inputMode="numeric"
              min={f.min}
              max={f.max}
              value={value ?? ''}
              onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
            />
            {f.unit && <span className="shrink-0 text-sm text-muted-foreground">{f.unit}</span>}
          </div>
        )}
      </Field>
    );
  return (
    <Field label={f.label} hint={f.hint} error={error}>
      {(p) => <Input {...p} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}
