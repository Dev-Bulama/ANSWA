import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Skeleton } from '@/components/ui/misc';
import { toMajorInput, toMinor } from '@/pages/app/commerce/common';
import { HoursEditor } from './common';

const LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 600, 720];
const lengthLabel = (m) =>
  m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;

/**
 * "Fill in from my business info" (D-190): the assistant drafts services and business hours from the
 * knowledge base; the owner edits, unticks or adds rows, then saves what they kept.
 */
export default function SuggestServicesDialog({ onClose }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [state, setState] = useState({ loading: true });
  const [rows, setRows] = useState([]);
  const [hours, setHours] = useState(null);
  const [useHours, setUseHours] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .post(`/w/${workspace.id}/services/suggest`, {})
      .then(({ suggestion: s }) => {
        if (!live) return;
        const taken = new Set(s.existing.map((n) => n.toLowerCase()));
        setRows(
          s.services.map((x, i) => ({
            key: i,
            keep: !taken.has(x.name.toLowerCase()),
            exists: taken.has(x.name.toLowerCase()),
            name: x.name,
            description: x.description ?? '',
            durationMin: x.durationMin,
            price: toMajorInput(x.price),
            deposit: toMajorInput(x.deposit),
          })),
        );
        setHours(s.hours ?? s.currentHours ?? {});
        setUseHours(Boolean(s.hours));
        setState({ loading: false, source: s.source, found: Boolean(s.hours), basedOn: s.basedOn });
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
      const out = await api.post(`/w/${workspace.id}/services/suggest/apply`, {
        services: kept.map((r) => ({
          name: r.name.trim(),
          description: r.description.trim() || null,
          durationMin: Number(r.durationMin),
          price: toMinor(r.price),
          deposit: Math.min(toMinor(r.deposit), toMinor(r.price) || toMinor(r.deposit)),
        })),
        hours: useHours ? hours : null,
      });
      qc.invalidateQueries({ queryKey: ['services', workspace.id] });
      qc.invalidateQueries({ queryKey: ['bookings-settings', workspace.id] });
      toast.success(
        [
          out.added ? `Added ${out.added} service${out.added === 1 ? '' : 's'}` : null,
          out.hoursSaved ? 'business hours saved' : null,
        ]
          .filter(Boolean)
          .join(' and ') || 'Nothing new to add',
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
      title="Fill in from your business info"
      description="Your assistant drafted these from what it knows about your business. Change anything before saving."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={save}
            loading={saving}
            disabled={state.loading || state.error || (!kept.length && !useHours)}
          >
            {kept.length
              ? `Add ${kept.length} service${kept.length === 1 ? '' : 's'}${useHours ? ' and hours' : ''}`
              : 'Save hours'}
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
        <Alert variant="danger" title="Couldn’t draft your services">
          {state.error}
        </Alert>
      ) : (
        <div className="min-w-0 space-y-5">
          {state.source !== 'ai' && (
            <Alert title={state.basedOn ? 'A starting point' : 'Not much to go on yet'}>
              {state.basedOn
                ? 'These are typical services for your kind of business, with any prices and hours we found in your info.'
                : 'Train your assistant on your website or a price list (Bots & Training) for a closer draft. Meanwhile, here are typical services for your kind of business.'}{' '}
              Prices left at 0 show as free: set them before saving.
            </Alert>
          )}
          <section className="min-w-0 space-y-3">
            <h3 className="text-sm font-semibold">Services</h3>
            {rows.map((r) => (
              <div
                key={r.key}
                className={`min-w-0 rounded-lg border border-border p-3 ${r.keep ? '' : 'opacity-60'}`}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Add ${r.name || 'this service'}`}
                    checked={r.keep}
                    onChange={(e) => update(r.key, { keep: e.target.checked })}
                  />
                  <Input
                    aria-label="Service name"
                    className="min-w-0 flex-1"
                    value={r.name}
                    onChange={(e) => update(r.key, { name: e.target.value })}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className="shrink-0"
                    aria-label={`Remove ${r.name}`}
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                {r.exists && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    You already have a service with this name.
                  </p>
                )}
                <div className="mt-2 grid min-w-0 grid-cols-3 gap-2">
                  <Field label="Length">
                    {(a) => (
                      <Select
                        {...a}
                        value={r.durationMin}
                        onChange={(e) => update(r.key, { durationMin: Number(e.target.value) })}
                      >
                        {[...new Set([...LENGTHS, r.durationMin])]
                          .sort((x, y) => x - y)
                          .map((m) => (
                            <option key={m} value={m}>
                              {lengthLabel(m)}
                            </option>
                          ))}
                      </Select>
                    )}
                  </Field>
                  <Field label={`Price (${workspace.currency ?? 'NGN'})`}>
                    {(a) => (
                      <Input
                        {...a}
                        inputMode="decimal"
                        value={r.price}
                        onChange={(e) => update(r.key, { price: e.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="Deposit">
                    {(a) => (
                      <Input
                        {...a}
                        inputMode="decimal"
                        value={r.deposit}
                        onChange={(e) => update(r.key, { deposit: e.target.value })}
                      />
                    )}
                  </Field>
                </div>
                {r.description && (
                  <p className="mt-2 text-xs text-muted-foreground">{r.description}</p>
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
                    name: '',
                    description: '',
                    durationMin: 60,
                    price: '0',
                    deposit: '0',
                  },
                ])
              }
            >
              <Plus className="size-4" /> Add another
            </Button>
          </section>
          <section className="min-w-0 space-y-2">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={useHours}
                onChange={(e) => setUseHours(e.target.checked)}
              />
              Also set business hours
            </label>
            <p className="text-xs text-muted-foreground">
              {state.found
                ? 'Found in your business info. Times are in '
                : 'We couldn’t find your opening hours: these are your current ones. Times are in '}
              {workspace.timezone ?? 'UTC'}.
            </p>
            {useHours && <HoursEditor value={hours} onChange={setHours} />}
          </section>
        </div>
      )}
    </Dialog>
  );
}
