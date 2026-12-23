import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Skeleton } from '@/components/ui/misc';
import { HoursEditor } from './common';

/**
 * "Fill in for me" on Bookings → Team (D-190): working hours and services per person, drafted from the
 * business info. The owner adjusts or unticks each person before saving.
 */
export default function SuggestTeamDialog({ onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [state, setState] = useState({ loading: true });
  const [rows, setRows] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .post(`/w/${workspace.id}/staff/suggest`, {})
      .then(({ suggestion: s }) => {
        if (!live) return;
        setRows(
          s.people.map((p, i) => ({
            key: i,
            keep: true,
            id: p.id,
            name: p.name,
            own: Boolean(p.hours),
            hours: p.hours ?? s.businessHours,
            serviceIds: p.serviceIds,
            found: p.found,
          })),
        );
        setState({ loading: false, services: s.services, businessHours: s.businessHours });
      })
      .catch((err) => live && setState({ loading: false, error: err.message }));
    return () => {
      live = false;
    };
  }, [workspace.id]);

  const update = (key, patch) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const kept = rows.filter((r) => r.keep && r.name.trim());

  const save = async () => {
    setSaving(true);
    try {
      const out = await api.post(`/w/${workspace.id}/staff/suggest/apply`, {
        people: kept.map((r) => ({
          id: r.id ?? null,
          name: r.name.trim(),
          hours: r.own ? r.hours : null,
          serviceIds: r.serviceIds,
        })),
      });
      qc.invalidateQueries({ queryKey: ['staff', workspace.id] });
      qc.invalidateQueries({ queryKey: ['services', workspace.id] });
      toast.success(
        [
          out.added ? `Added ${out.added} team member${out.added === 1 ? '' : 's'}` : null,
          out.updated ? `updated ${out.updated}` : null,
        ]
          .filter(Boolean)
          .join(', ') || 'Saved',
      );
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title="Fill in your team’s hours"
      description="Your assistant drafted who works when, and what each person does, from your business info. Change anything before saving."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            loading={saving}
            disabled={state.loading || state.error || !kept.length}
          >
            Save {kept.length} {kept.length === 1 ? 'person' : 'people'}
          </Button>
        </>
      }
    >
      {state.loading ? (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Sparkles className="size-4 animate-pulse text-primary" /> Reading your business info…
          </p>
          <Skeleton className="h-24 rounded-lg" />
          <Skeleton className="h-24 rounded-lg" />
        </div>
      ) : state.error ? (
        <Alert variant="danger" title="Couldn’t draft your team">
          {state.error}
        </Alert>
      ) : (
        <div className="min-w-0 space-y-3">
          {!rows.some((r) => r.found) && (
            <Alert title="Nothing about your team in your info yet">
              Everyone starts on your business hours. Set their own days here, or train your
              assistant with a staff rota for a closer draft next time.
            </Alert>
          )}
          {rows.map((r) => (
            <div
              key={r.key}
              className={`min-w-0 space-y-3 rounded-lg border border-border p-3 ${r.keep ? '' : 'opacity-60'}`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`Save ${r.name || 'this person'}`}
                  checked={r.keep}
                  onChange={(e) => update(r.key, { keep: e.target.checked })}
                />
                {r.id ? (
                  <span className="min-w-0 flex-1 truncate font-medium">{r.name}</span>
                ) : (
                  <Input
                    aria-label="Name"
                    className="min-w-0 flex-1"
                    value={r.name}
                    placeholder="Name"
                    onChange={(e) => update(r.key, { name: e.target.value })}
                  />
                )}
                {!r.id && (
                  <Badge variant="secondary" className="shrink-0">
                    New
                  </Badge>
                )}
                {!r.id && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0"
                    aria-label={`Remove ${r.name || 'this person'}`}
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
              <Field label="Working hours">
                {(a) => (
                  <Select
                    {...a}
                    value={r.own ? 'own' : 'business'}
                    onChange={(e) => update(r.key, { own: e.target.value === 'own' })}
                  >
                    <option value="business">Same as business hours</option>
                    <option value="own">Their own hours</option>
                  </Select>
                )}
              </Field>
              {r.own && (
                <HoursEditor value={r.hours} onChange={(h) => update(r.key, { hours: h })} />
              )}
              {state.services.length > 0 && (
                <fieldset className="min-w-0">
                  <legend className="mb-1 text-sm font-medium">What they do</legend>
                  <div className="flex flex-wrap gap-2">
                    {state.services.map((s) => (
                      <label
                        key={s.id}
                        className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={r.serviceIds.includes(s.id)}
                          onChange={(e) =>
                            update(r.key, {
                              serviceIds: e.target.checked
                                ? [...r.serviceIds, s.id]
                                : r.serviceIds.filter((x) => x !== s.id),
                            })
                          }
                        />
                        {s.name}
                      </label>
                    ))}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    None ticked: they take any service that isn’t limited to certain people.
                  </p>
                </fieldset>
              )}
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setRows((rs) => [
                ...rs,
                {
                  key: Date.now(),
                  keep: true,
                  id: null,
                  name: '',
                  own: false,
                  hours: state.businessHours,
                  serviceIds: [],
                  found: false,
                },
              ])
            }
          >
            <Plus className="size-4" /> Add someone
          </Button>
        </div>
      )}
    </Dialog>
  );
}
