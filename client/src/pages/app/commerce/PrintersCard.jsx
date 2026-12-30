// D-222: kitchen printers that fetch tickets over the internet (Star CloudPRNT, Epson Server Direct Print).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Printer, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Badge } from '@/components/ui/misc';
import { Snippet } from '@/pages/app/channels/common';

const KINDS = [
  ['star', 'Star (CloudPRNT)', 'mC-Print, TSP100IV, TSP650II with CloudPRNT'],
  ['epson', 'Epson (Server Direct Print)', 'TM-m30, TM-T88 and other ePOS printers'],
];
const WIDTHS = [
  [32, '58 mm paper'],
  [48, '80 mm paper'],
];
const HOW = {
  star: 'Open the printer’s web page (type its IP address in a browser, from the same Wi-Fi), go to CloudPRNT, switch it on and paste this address as the Server URL. Set the polling time to 5 seconds and save.',
  epson:
    'Open the printer’s web page (its IP address, same Wi-Fi), go to Server Direct Print, switch it on and paste this address as the URL. Set the interval to 5 seconds and save.',
};

export default function PrintersCard({ workspace, canManage }) {
  const qc = useQueryClient();
  const key = ['printers', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/commerce/printers`),
    refetchInterval: 15_000,
  });
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const printers = q.data?.printers ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const run = async (fn, ok) => {
    try {
      await fn();
      if (ok) toast.success(ok);
      refresh();
    } catch (err) {
      toast.error(err.message);
    }
  };
  const add = async () => {
    setBusy(true);
    await run(
      () => api.post(`/w/${workspace.id}/commerce/printers`, draft),
      'Printer added. Paste its address into the printer.',
    );
    setBusy(false);
    setDraft(null);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Kitchen printers</CardTitle>
        <CardDescription>
          New orders print by themselves on a receipt printer connected to the internet, even with
          no screen open.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {printers.map((p) => (
          <div key={p.id} className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium">{p.name}</div>
                <div className="text-xs text-muted-foreground">
                  {KINDS.find(([k]) => k === p.kind)?.[1]} ·{' '}
                  {WIDTHS.find(([w]) => w === p.width)?.[1] ?? `${p.width} characters`}
                </div>
              </div>
              <Badge variant={p.online ? 'success' : 'secondary'} className="shrink-0">
                {p.online
                  ? 'Connected'
                  : p.lastSeenAt
                    ? `Last seen ${timeAgo(p.lastSeenAt)}`
                    : 'Waiting for printer'}
              </Badge>
            </div>
            <Snippet code={p.url} />
            {!p.lastSeenAt && <p className="text-xs text-muted-foreground">{HOW[p.kind]}</p>}
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    run(
                      () => api.post(`/w/${workspace.id}/commerce/printers/${p.id}/test`),
                      'Test page sent. It prints within a few seconds.',
                    )
                  }
                >
                  <Printer className="size-4" /> Test print
                </Button>
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    label={`Print on ${p.name}`}
                    checked={p.active}
                    onChange={(v) =>
                      run(() =>
                        api.patch(`/w/${workspace.id}/commerce/printers/${p.id}`, { active: v }),
                      )
                    }
                  />
                  On
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  aria-label={`Remove ${p.name}`}
                  onClick={() =>
                    run(
                      () => api.delete(`/w/${workspace.id}/commerce/printers/${p.id}`),
                      'Printer removed',
                    )
                  }
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            )}
          </div>
        ))}
        {canManage &&
          (draft ? (
            <div className="space-y-3 rounded-lg border border-border p-3">
              <Field label="Name">
                {(a) => (
                  <Input
                    {...a}
                    placeholder="Kitchen"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                )}
              </Field>
              <div role="radiogroup" aria-label="Printer brand" className="grid gap-2">
                {KINDS.map(([k, label, hint]) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={draft.kind === k}
                    onClick={() => setDraft({ ...draft, kind: k })}
                    className={`rounded-lg border p-2 text-left text-sm ${draft.kind === k ? 'border-primary bg-primary/5' : 'border-border'}`}
                  >
                    <div className="font-medium">{label}</div>
                    <div className="text-xs text-muted-foreground">{hint}</div>
                  </button>
                ))}
              </div>
              <div role="radiogroup" aria-label="Paper width" className="flex gap-2">
                {WIDTHS.map(([w, label]) => (
                  <Button
                    key={w}
                    type="button"
                    size="sm"
                    role="radio"
                    aria-checked={draft.width === w}
                    variant={draft.width === w ? 'default' : 'outline'}
                    onClick={() => setDraft({ ...draft, width: w })}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
                <Button onClick={add} loading={busy} disabled={!draft.name.trim()}>
                  Add printer
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="outline"
              onClick={() => setDraft({ name: 'Kitchen', kind: 'star', width: 48 })}
            >
              <Printer className="size-4" /> Add a printer
            </Button>
          ))}
        <p className="text-xs text-muted-foreground">
          Another printer? Open the Kitchen screen on a computer or tablet connected to it and
          switch on <b>Print new orders here</b>.
        </p>
      </CardContent>
    </Card>
  );
}
