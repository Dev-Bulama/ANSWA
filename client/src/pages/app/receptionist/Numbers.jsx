import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import { Phone, PhoneCall, PhoneForwarded, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { ReceptionistTabs, phone } from './common';

const COUNTRIES = [
  ['US', 'United States'],
  ['CA', 'Canada'],
  ['GB', 'United Kingdom'],
  ['NG', 'Nigeria'],
  ['ZA', 'South Africa'],
  ['KE', 'Kenya'],
];

/** One click: we pick a free number in the business's country and wire it to the assistant. */
function ConnectDialog({ open, onClose, workspace }) {
  const qc = useQueryClient();
  const [country, setCountry] = useState(
    COUNTRIES.some(([k]) => k === workspace.country) ? workspace.country : 'US',
  );
  const [areaCode, setAreaCode] = useState('');
  const [results, setResults] = useState(null);
  const [done, setDone] = useState(null);
  const finish = (r) => {
    qc.invalidateQueries({ queryKey: ['receptionist', workspace.id] });
    setDone(r.number);
  };
  const connect = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/numbers/connect`, {
        country,
        areaCode: areaCode || null,
      }),
    onSuccess: finish,
    onError: (err) => toast.error(err.message),
  });
  const choose = useMutation({
    mutationFn: (n) =>
      api.post(`/w/${workspace.id}/receptionist/numbers`, {
        e164: n.e164,
        country,
        locality: n.locality,
      }),
    onSuccess: finish,
    onError: (err) =>
      toast.error(
        err.fields && Object.keys(err.fields).length
          ? `${err.message}: ${Object.entries(err.fields)
              .map(([k, v]) => `${k}: ${v}`)
              .join(', ')}`
          : err.message,
      ),
  });
  const search = async () => {
    try {
      setResults(
        await api.get(
          `/w/${workspace.id}/receptionist/numbers/search?country=${country}${areaCode ? `&areaCode=${areaCode}` : ''}`,
        ),
      );
    } catch (err) {
      toast.error(err.message);
    }
  };
  if (done)
    return (
      <Dialog
        open={open}
        onClose={onClose}
        title="Your AI phone line is ready 🎉"
        footer={
          <>
            <Button variant="outline" onClick={onClose}>
              Done
            </Button>
            <Link to={wsPath(workspace, 'receptionist/test')} className={buttonVariants()}>
              Try a test call
            </Link>
          </>
        }
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-muted/40 p-4 text-center">
            <p className="text-sm text-muted-foreground">Your assistant answers on</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{phone(done.e164)}</p>
            {done.setup === 'activating' && (
              <p className="mt-1 text-xs text-muted-foreground">
                Activating: ready in a few minutes.
              </p>
            )}
          </div>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>
              <b>Keep your current number:</b> from your business phone, dial{' '}
              <code className="rounded bg-muted px-1 font-mono">**61*{done.e164}#</code> and press
              call. Calls you don’t answer now go to your assistant.
            </li>
            <li>Or simply share the new number with customers and put it on your website.</li>
          </ol>
        </div>
      </Dialog>
    );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Get your AI phone line"
      description="We set up a number for your business and connect it to your assistant. It’s included in your plan."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => connect.mutate()}
            loading={connect.isPending}
            disabled={choose.isPending}
          >
            <PhoneCall className="size-4" /> Get my number
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Country">
          {(p) => (
            <Select
              {...p}
              value={country}
              onChange={(e) => {
                setCountry(e.target.value);
                setResults(null);
              }}
            >
              {COUNTRIES.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Area code" optional hint="Leave empty for any number.">
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              placeholder={country === 'NG' ? '201' : '214'}
              value={areaCode}
              onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
            />
          )}
        </Field>
      </div>
      <details className="mt-4" onToggle={(e) => e.currentTarget.open && !results && search()}>
        <summary className="cursor-pointer text-sm text-muted-foreground">
          I’d like to pick the number myself
        </summary>
        {results && (
          <div className="mt-3">
            {results.demo && (
              <Alert className="mb-3" title="Demo numbers">
                Fictional numbers for trying things out.
              </Alert>
            )}
            {!results.numbers.length ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                No numbers free here. Try another area code.
              </p>
            ) : (
              <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {results.numbers.map((n) => (
                  <li key={n.e164} className="flex items-center gap-3 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium tabular-nums">{phone(n.e164)}</p>
                      {n.locality && (
                        <p className="truncate text-xs text-muted-foreground">{n.locality}</p>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      onClick={() => choose.mutate(n)}
                      loading={choose.isPending && choose.variables?.e164 === n.e164}
                      disabled={choose.isPending || connect.isPending}
                    >
                      Use this
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <Button variant="link" size="sm" className="mt-1 px-0" onClick={search}>
              <Search className="size-4" /> Show other numbers
            </Button>
          </div>
        )}
      </details>
    </Dialog>
  );
}

export default function Numbers() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [buying, setBuying] = useState(false);
  const [releasing, setReleasing] = useState(null);
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['receptionist', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist`),
  });
  const release = useMutation({
    mutationFn: (n) => api.del(`/w/${workspace.id}/receptionist/numbers/${n.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['receptionist', workspace.id] });
      setReleasing(null);
      toast.success('Number released');
    },
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const nums = q.data?.numbers ?? [];
  const main = nums[0];
  return (
    <div>
      <PageHeader
        title="AI Receptionist"
        description="Your receptionist’s phone numbers, and how to forward your existing line."
        actions={
          canManage && (
            <Button onClick={() => setBuying(true)}>
              <Plus className="size-4" /> Get my AI phone line
            </Button>
          )
        }
      />
      <ReceptionistTabs />
      {!q.data ? (
        <Skeleton className="h-64 rounded-xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle>Numbers</CardTitle>
              <CardDescription>
                Give this number to customers, put it on your website, or forward your current
                number to it.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!nums.length ? (
                <EmptyState
                  icon={Phone}
                  title="No phone line yet"
                  description="Get a number for your business in one click (included in your plan). Keep your existing number by forwarding it."
                  action={
                    canManage && (
                      <Button onClick={() => setBuying(true)}>Get my AI phone line</Button>
                    )
                  }
                />
              ) : (
                <ul className="divide-y divide-border">
                  {nums.map((n) => (
                    <li key={n.id} className="flex items-center gap-3 py-3">
                      <div className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                        <Phone className="size-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 font-medium tabular-nums">
                          {phone(n.e164)} {n.isDemo && <Badge variant="secondary">Demo</Badge>}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {[
                            n.type === 'toll_free'
                              ? 'Toll-free'
                              : n.type === 'mobile'
                                ? 'Mobile'
                                : 'Local',
                            n.locality,
                            n.setup === 'activating' ? 'Activating…' : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>
                      <CopyButton text={n.e164} label="Copy" className="shrink-0" />
                      {canManage && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="shrink-0"
                          aria-label={`Release ${n.e164}`}
                          onClick={() => setReleasing(n)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          <Card className="min-w-0">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <PhoneForwarded className="size-5" /> Keep your number: forward it
              </CardTitle>
              <CardDescription>
                Dial these codes from your business phone so calls you can’t answer go to your
                assistant
                {main ? ` on ${phone(main.e164)}` : ' (get a number first)'}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {q.data.forwardingGuides.map((g) => {
                const code = (s) => s?.replace('{number}', main?.e164 ?? '<your number>');
                return (
                  <div key={g.carrier} className="min-w-0">
                    <p className="text-sm font-medium">{g.carrier}</p>
                    {g.note ? (
                      <p className="text-sm text-muted-foreground">{code(g.note)}</p>
                    ) : (
                      <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                        <dt className="text-muted-foreground">No answer</dt>
                        <dd className="break-all font-mono">{code(g.noAnswer)}</dd>
                        <dt className="text-muted-foreground">Busy</dt>
                        <dd className="break-all font-mono">{code(g.busy)}</dd>
                        <dt className="text-muted-foreground">Unreachable</dt>
                        <dd className="break-all font-mono">{code(g.unreachable)}</dd>
                        <dt className="text-muted-foreground">Turn off</dt>
                        <dd className="break-all font-mono">{g.cancel}</dd>
                      </dl>
                    )}
                  </div>
                );
              })}
              <p className="text-xs text-muted-foreground">
                Then call your business number from another phone and let it ring: your assistant
                should pick up.
              </p>
            </CardContent>
          </Card>
        </div>
      )}
      {buying && <ConnectDialog open onClose={() => setBuying(false)} workspace={workspace} />}
      <ConfirmDialog
        open={Boolean(releasing)}
        onClose={() => setReleasing(null)}
        onConfirm={() => release.mutate(releasing)}
        loading={release.isPending}
        destructive
        title="Release this phone line?"
        description={`${phone(releasing?.e164)} stops working immediately and may be given to someone else. Calls forwarded to it will fail.`}
        confirmLabel="Release number"
      />
    </div>
  );
}
