import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Phone, PhoneForwarded, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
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

function BuyDialog({ open, onClose, workspace }) {
  const qc = useQueryClient();
  const [country, setCountry] = useState(workspace.country === 'NG' ? 'NG' : 'US');
  const [type, setType] = useState('local');
  const [areaCode, setAreaCode] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const search = async (e) => {
    e?.preventDefault();
    setSearching(true);
    try {
      setResults(
        await api.get(
          `/w/${workspace.id}/receptionist/numbers/search?country=${country}&type=${type}${areaCode ? `&areaCode=${areaCode}` : ''}`,
        ),
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSearching(false);
    }
  };
  const buy = useMutation({
    mutationFn: (n) =>
      api.post(`/w/${workspace.id}/receptionist/numbers`, {
        e164: n.e164,
        type,
        country,
        locality: n.locality,
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['receptionist', workspace.id] });
      toast.success(
        `${phone(r.number.e164)} is yours. Calls to it are answered by your assistant.`,
      );
      onClose();
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Get a phone number"
      description="Choose a number for your business. It answers calls and sends text-backs."
      size="lg"
    >
      <form
        className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,8rem)_auto] sm:items-end"
        onSubmit={search}
      >
        <Field label="Country">
          {(p) => (
            <Select {...p} value={country} onChange={(e) => setCountry(e.target.value)}>
              {COUNTRIES.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Type">
          {(p) => (
            <Select {...p} value={type} onChange={(e) => setType(e.target.value)}>
              <option value="local">Local</option>
              <option value="toll_free">Toll-free</option>
              <option value="mobile">Mobile</option>
            </Select>
          )}
        </Field>
        <Field label="Area code" optional>
          {(p) => (
            <Input
              {...p}
              inputMode="numeric"
              placeholder="214"
              value={areaCode}
              onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
            />
          )}
        </Field>
        <Button type="submit" loading={searching}>
          <Search className="size-4" /> Search
        </Button>
      </form>
      {results && (
        <div className="mt-4">
          {results.demo && (
            <Alert className="mb-3" title="Demo numbers">
              These are fictional numbers for trying things out. Real numbers appear once the
              platform’s phone provider is connected.
            </Alert>
          )}
          {!results.numbers.length ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No numbers available. Try another area code.
            </p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {results.numbers.map((n) => (
                <li key={n.e164} className="flex items-center gap-3 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium tabular-nums">{phone(n.e164)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {[n.locality, n.capabilities.sms ? 'Voice + SMS' : 'Voice only']
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <span className="shrink-0 text-sm text-muted-foreground">{n.priceLabel}</span>
                  <Button
                    size="sm"
                    className="shrink-0"
                    onClick={() => buy.mutate(n)}
                    loading={buy.isPending && buy.variables?.e164 === n.e164}
                    disabled={buy.isPending}
                  >
                    Choose
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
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
              <Plus className="size-4" /> Get a number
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
                  title="No number yet"
                  description="Get a local or toll-free number in a minute. Keep your existing number by forwarding it."
                  action={
                    canManage && <Button onClick={() => setBuying(true)}>Get a number</Button>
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
                            n.priceLabel,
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
      {buying && <BuyDialog open onClose={() => setBuying(false)} workspace={workspace} />}
      <ConfirmDialog
        open={Boolean(releasing)}
        onClose={() => setReleasing(null)}
        onConfirm={() => release.mutate(releasing)}
        loading={release.isPending}
        destructive
        title="Release this number?"
        description={`${phone(releasing?.e164)} stops working immediately and may be given to someone else. Calls forwarded to it will fail.`}
        confirmLabel="Release number"
      />
    </div>
  );
}
