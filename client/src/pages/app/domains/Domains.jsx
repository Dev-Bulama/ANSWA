import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  CheckCircle2,
  ExternalLink,
  Globe,
  Mail,
  Search,
  Server,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Dialog } from '@/components/ui/dialog';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

const PERKS = [
  [
    Globe,
    'Search and buy a domain',
    'Find a name like yourbusiness.com.ng or .com and pay in your currency.',
  ],
  [Server, 'Hosting set up for you', 'A hosting account for your website, pointed at your domain.'],
  [
    Mail,
    'Email that just works',
    'We add the business email DNS records for you, so there is nothing to copy and paste.',
  ],
  [
    ShieldCheck,
    'Renewals you won’t forget',
    'Automatic renewal with your saved card, and reminders before anything expires.',
  ],
];

const STATUS_VARIANT = {
  active: 'success',
  pending_payment: 'warning',
  paid: 'default',
  provisioning: 'default',
  waiting_funds: 'default',
  failed: 'danger',
  expired: 'danger',
};

/** Follow the server's answer to a payment-starting request. */
function go(r) {
  if (r?.url) window.location.href = r.url;
}

/** Domains & Hosting (D-116): search, buy (paid to the platform), manage DNS, connect email. */
export default function Domains() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['domains', workspace.id];
  const q = useQuery({ queryKey: key, queryFn: () => api.get(`/w/${workspace.id}/domains`) });
  const [params, setParams] = useSearchParams();

  useEffect(() => {
    const p = params.get('payment');
    if (!p) return;
    if (p === 'paid')
      toast.success('Payment received. We’re setting it up now; this usually takes a minute.');
    else if (p === 'failed') toast.error('The payment didn’t go through. Please try again.');
    else toast.message('We’re waiting for the payment to be confirmed.');
    params.delete('payment');
    setParams(params, { replace: true });
    qc.invalidateQueries({ queryKey: key });
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-96" />;
  const { offer, services } = q.data;
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Domains & Hosting"
        description="Buy a web address and hosting for your business without leaving the dashboard."
        actions={!offer.selling && <Badge>Coming soon</Badge>}
      />
      {offer.selling ? (
        <>
          {offer.demo && (
            <Alert title="Demo Mode">
              Purchases here are simulated: nothing is registered for real.
            </Alert>
          )}
          <Buy offer={offer} onDone={refresh} />
          <MyDomains services={services} offer={offer} onChange={refresh} />
          <HowItWorks />
        </>
      ) : (
        <Waitlist offer={offer} />
      )}
      <p className="text-sm text-muted-foreground">
        Already have a domain somewhere else?{' '}
        <Link className="underline" to={wsPath(workspace, 'email')}>
          Set up business email on it
        </Link>{' '}
        or{' '}
        <Link className="underline" to={wsPath(workspace, 'channels')}>
          add the chat widget to your website
        </Link>
        .
      </p>
    </div>
  );
}

// ------------------------------------------------------------------ buying

function Buy({ offer, onDone }) {
  const { workspace } = useWorkspace();
  const [term, setTerm] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState(null);
  const [chosen, setChosen] = useState(null); // { domain } | { hostingOnly: true }

  const search = async (e) => {
    e.preventDefault();
    if (!term.trim()) return;
    setSearching(true);
    try {
      setResults(
        await api.get(`/w/${workspace.id}/domains/search?q=${encodeURIComponent(term.trim())}`),
      );
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSearching(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Find your web address</CardTitle>
        <CardDescription>
          Type your business name. We check every ending we sell and show the price per year.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form onSubmit={search} className="flex flex-wrap gap-2">
          <Input
            className="min-w-0 flex-1"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="adafoods or adafoods.com.ng"
            aria-label="Domain name"
            maxLength={253}
          />
          <Button type="submit" loading={searching} className="shrink-0">
            <Search className="size-4" /> Search
          </Button>
        </form>
        {results?.unsupported && (
          <p className="text-sm text-muted-foreground">
            We don’t sell .{results.unsupported} names yet. Here are the endings we do sell.
          </p>
        )}
        {results && (
          <ul className="divide-y rounded-lg border">
            {results.results.map((r) => (
              <li key={r.domain} className="flex flex-wrap items-center gap-3 p-3">
                {r.available ? (
                  <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
                ) : (
                  <XCircle className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="min-w-0 flex-1 break-all font-medium">{r.domain}</span>
                {r.available ? (
                  <>
                    <span className="text-sm">
                      {formatMoney(r.price, results.currency)}
                      <span className="text-muted-foreground"> / year</span>
                    </span>
                    <Button
                      size="sm"
                      onClick={() => setChosen({ domain: r.domain, price: r.price })}
                    >
                      Buy
                    </Button>
                  </>
                ) : (
                  <span className="text-sm text-muted-foreground">Taken</span>
                )}
              </li>
            ))}
          </ul>
        )}
        {offer.hosting.length > 0 && (
          <p className="text-sm text-muted-foreground">
            Only need hosting for a domain you already own?{' '}
            <button
              type="button"
              className="font-medium text-primary underline"
              onClick={() => setChosen({ hostingOnly: true })}
            >
              Buy hosting only
            </button>
          </p>
        )}
      </CardContent>
      {chosen && (
        <CheckoutDialog
          offer={offer}
          chosen={chosen}
          onClose={() => setChosen(null)}
          onDone={onDone}
        />
      )}
    </Card>
  );
}

const EMPTY_CONTACT = {
  name: '',
  company: '',
  email: '',
  phoneCc: '234',
  phone: '',
  address: '',
  city: '',
  state: '',
  country: 'NG',
  zipcode: '',
};

function CheckoutDialog({ offer, chosen, onClose, onDone }) {
  const { workspace } = useWorkspace();
  const [years, setYears] = useState(1);
  const [plan, setPlan] = useState(chosen.hostingOnly ? (offer.hosting[0]?.key ?? '') : '');
  const [months, setMonths] = useState(12);
  const [site, setSite] = useState('');
  const [contact, setContact] = useState(offer.contact ?? EMPTY_CONTACT);
  const [payWith, setPayWith] = useState('card');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);

  const hostingPlan = offer.hosting.find((p) => p.key === plan);
  const total =
    (chosen.domain ? chosen.price * years : 0) + (hostingPlan ? hostingPlan.monthly * months : 0);
  const c = (k) => ({
    value: contact[k] ?? '',
    onChange: (e) => setContact((v) => ({ ...v, [k]: e.target.value })),
  });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const r = await api.post(`/w/${workspace.id}/domains/checkout`, {
        ...(chosen.domain ? { domain: chosen.domain, years } : {}),
        ...(plan ? { hosting: { plan, months, ...(site ? { domain: site } : {}) } } : {}),
        contact: {
          ...contact,
          company: contact.company || undefined,
          state: contact.state || undefined,
        },
        payWith,
      });
      onDone();
      if (r.url) go(r);
      else {
        toast.success('Order placed.');
        onClose();
      }
    } catch (err) {
      const f = {};
      for (const [k, v] of Object.entries(err.fields ?? {})) f[k.replace(/^contact\./, '')] = v;
      setErrors(f);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={chosen.domain ? `Buy ${chosen.domain}` : 'Buy hosting'}
      description="You pay us; we register it in your business’s name straight away."
    >
      <form onSubmit={submit} className="space-y-5">
        {chosen.domain && (
          <Field label="How long?">
            {(a) => (
              <Select {...a} value={years} onChange={(e) => setYears(Number(e.target.value))}>
                {[1, 2, 3, 5].map((y) => (
                  <option key={y} value={y}>
                    {y} year{y > 1 ? 's' : ''} · {formatMoney(chosen.price * y, offer.currency)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {offer.hosting.length > 0 && (
          <fieldset className="min-w-0 space-y-3 rounded-lg border p-3">
            <legend className="px-1 text-sm font-medium">
              Website hosting {chosen.domain && '(optional)'}
            </legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {chosen.domain && (
                <label className="flex cursor-pointer gap-2 rounded-lg border p-3 text-sm has-[:checked]:border-primary">
                  <input type="radio" name="plan" checked={!plan} onChange={() => setPlan('')} />
                  <span>No hosting</span>
                </label>
              )}
              {offer.hosting.map((p) => (
                <label
                  key={p.key}
                  className="flex cursor-pointer gap-2 rounded-lg border p-3 text-sm has-[:checked]:border-primary"
                >
                  <input
                    type="radio"
                    name="plan"
                    checked={plan === p.key}
                    onChange={() => setPlan(p.key)}
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {p.name} · {formatMoney(p.monthly, offer.currency)}/month
                    </span>
                    {p.features && (
                      <span className="block text-xs text-muted-foreground">{p.features}</span>
                    )}
                  </span>
                </label>
              ))}
            </div>
            {plan && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Pay for">
                  {(a) => (
                    <Select
                      {...a}
                      value={months}
                      onChange={(e) => setMonths(Number(e.target.value))}
                    >
                      {[1, 3, 6, 12, 24].map((m) => (
                        <option key={m} value={m}>
                          {m} month{m > 1 ? 's' : ''}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {!chosen.domain && (
                  <Field
                    label="Your domain"
                    hint="The domain you already own"
                    error={errors.domain}
                  >
                    {(a) => (
                      <Input
                        {...a}
                        value={site}
                        onChange={(e) => setSite(e.target.value.trim().toLowerCase())}
                        placeholder="mybusiness.com"
                        required
                      />
                    )}
                  </Field>
                )}
              </div>
            )}
          </fieldset>
        )}

        <fieldset className="min-w-0 space-y-3">
          <legend className="text-sm font-medium">Owner details</legend>
          <p className="text-xs text-muted-foreground">
            Domain registries need the real owner’s details.
            {offer.privacy && ' We hide them from public lookups where the ending allows it.'}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Full name" error={errors.name}>
              {(a) => <Input {...a} {...c('name')} required />}
            </Field>
            <Field label="Business name" optional error={errors.company}>
              {(a) => <Input {...a} {...c('company')} />}
            </Field>
            <Field label="Email" error={errors.email}>
              {(a) => <Input {...a} type="email" {...c('email')} required />}
            </Field>
            <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2">
              <Field label="Code" error={errors.phoneCc}>
                {(a) => <Input {...a} {...c('phoneCc')} inputMode="numeric" required />}
              </Field>
              <Field label="Phone" error={errors.phone}>
                {(a) => <Input {...a} {...c('phone')} inputMode="tel" required />}
              </Field>
            </div>
            <Field label="Street address" className="sm:col-span-2" error={errors.address}>
              {(a) => <Input {...a} {...c('address')} required />}
            </Field>
            <Field label="City" error={errors.city}>
              {(a) => <Input {...a} {...c('city')} required />}
            </Field>
            <Field label="State" optional error={errors.state}>
              {(a) => <Input {...a} {...c('state')} />}
            </Field>
            <Field label="Country code" hint="Two letters, e.g. NG, GH, US" error={errors.country}>
              {(a) => (
                <Input
                  {...a}
                  value={contact.country}
                  onChange={(e) =>
                    setContact((v) => ({ ...v, country: e.target.value.toUpperCase().slice(0, 2) }))
                  }
                  required
                />
              )}
            </Field>
            <Field label="Postcode" error={errors.zipcode}>
              {(a) => <Input {...a} {...c('zipcode')} required />}
            </Field>
          </div>
        </fieldset>

        <Field label="Pay with">
          {(a) => (
            <Select {...a} value={payWith} onChange={(e) => setPayWith(e.target.value)}>
              <option value="card">Card</option>
              {offer.transfer && <option value="transfer">Bank transfer</option>}
            </Select>
          )}
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <span className="text-lg font-semibold">Total {formatMoney(total, offer.currency)}</span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={busy} disabled={total <= 0}>
              Continue to payment
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ managing

function MyDomains({ services, offer, onChange }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>My domains & hosting</CardTitle>
        <CardDescription>
          Everything you’ve bought, when it renews, and one-click DNS for business email.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {services.length === 0 ? (
          <EmptyState
            icon={Globe}
            title="Nothing here yet"
            description="Search for a name above to get your first domain."
          />
        ) : (
          <ul className="space-y-3">
            {services.map((s) => (
              <ServiceRow key={s.id} s={s} offer={offer} onChange={onChange} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function ServiceRow({ s, offer, onChange }) {
  const { workspace } = useWorkspace();
  const base = `/w/${workspace.id}/domains/${s.id}`;
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState('');

  const run = async (name, fn) => {
    setBusy(name);
    try {
      await fn();
    } catch (err) {
      toast.error(
        err.message,
        err.cta?.includes('email') ? { description: 'Open Business Email to start.' } : undefined,
      );
    } finally {
      setBusy('');
    }
  };
  const payWith = offer.transfer ? null : 'card';
  const pay = (method) =>
    run('pay', async () => go(await api.post(`${base}/pay`, { payWith: method })));

  return (
    <li className="rounded-xl border p-4">
      <div className="flex flex-wrap items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
          {s.kind === 'domain' ? <Globe className="size-4" /> : <Server className="size-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-medium [overflow-wrap:anywhere]">
            {s.domain}
            {s.kind === 'hosting' && (
              <span className="font-normal text-muted-foreground"> · hosting ({s.plan})</span>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            {s.expiresAt
              ? `${s.status === 'expired' ? 'Expired' : 'Renews'} ${formatDate(s.expiresAt)}`
              : s.priceLabel}
            {s.renewalPending && ' · renewal being processed'}
          </p>
        </div>
        <Badge variant={STATUS_VARIANT[s.status] ?? 'secondary'}>{s.statusLabel}</Badge>
      </div>

      {s.status === 'pending_payment' && (
        <div className="mt-3 flex flex-wrap gap-2">
          {payWith ? (
            <Button size="sm" loading={busy === 'pay'} onClick={() => pay('card')}>
              Pay {s.invoice ? formatMoney(s.invoice.total, s.currency) : ''}
            </Button>
          ) : (
            <>
              <Button size="sm" loading={busy === 'pay'} onClick={() => pay('card')}>
                Pay by card
              </Button>
              <Button size="sm" variant="outline" onClick={() => pay('transfer')}>
                Pay by transfer
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            loading={busy === 'cancel'}
            onClick={() =>
              run('cancel', async () => {
                await api.post(`${base}/cancel`);
                onChange();
              })
            }
          >
            Cancel order
          </Button>
        </div>
      )}

      {['paid', 'provisioning', 'waiting_funds'].includes(s.status) && (
        <p className="mt-3 text-sm text-muted-foreground">
          Payment received. We’re setting this up and will notify you when it’s ready.
        </p>
      )}
      {s.status === 'failed' && (
        <p className="mt-3 text-sm text-danger">
          Something went wrong while setting this up. Our team has been told and will sort it out.
        </p>
      )}

      {(s.status === 'active' || s.status === 'expired') && (
        <div className="mt-3 space-y-3">
          {s.kind === 'domain' && s.nameservers.length > 0 && (
            <p className="text-xs text-muted-foreground break-all">
              Nameservers: {s.nameservers.join(', ')}
            </p>
          )}
          {s.hosting && (
            <div className="rounded-lg bg-muted/40 p-3 text-sm">
              {s.hosting.ip && <p>Server IP: {s.hosting.ip}</p>}
              {s.hosting.username && <p>Username: {s.hosting.username}</p>}
              {s.hosting.panelUrl && (
                <a
                  className="inline-flex items-center gap-1 font-medium text-primary underline"
                  href={s.hosting.panelUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open the hosting control panel <ExternalLink className="size-3" />
                </a>
              )}
              <p className="text-xs text-muted-foreground">
                Your password was emailed to you by the hosting company.
              </p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {s.kind === 'domain' && s.status === 'active' && (
              <>
                <Button
                  size="sm"
                  loading={busy === 'email'}
                  onClick={() =>
                    run('email', async () => {
                      const r = await api.post(`${base}/connect-email`);
                      toast.success(
                        r.added.length
                          ? `Added ${r.added.length} email record${r.added.length > 1 ? 's' : ''}. We’ll check them shortly.`
                          : 'Your email records are already in place.',
                      );
                      onChange();
                    })
                  }
                >
                  <Mail className="size-4" /> Connect business email
                </Button>
                {s.dnsManaged && (
                  <Button size="sm" variant="outline" onClick={() => setDialog('record')}>
                    Add DNS record
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={() => setDialog('ns')}>
                  Change nameservers
                </Button>
              </>
            )}
            <Button
              size="sm"
              variant="outline"
              loading={busy === 'pay'}
              onClick={() => pay('card')}
            >
              Renew now
            </Button>
            <label className="ml-auto flex items-center gap-2 text-sm">
              Auto-renew
              <Switch
                checked={s.autoRenew}
                label={`Auto-renew ${s.domain}`}
                onChange={(v) =>
                  run('auto', async () => {
                    await api.patch(base, { autoRenew: v });
                    onChange();
                  })
                }
              />
            </label>
          </div>
        </div>
      )}
      {dialog === 'record' && (
        <RecordDialog base={base} onClose={() => setDialog(null)} onDone={onChange} />
      )}
      {dialog === 'ns' && (
        <NameserverDialog
          base={base}
          current={s.nameservers}
          onClose={() => setDialog(null)}
          onDone={onChange}
        />
      )}
    </li>
  );
}

function RecordDialog({ base, onClose, onDone }) {
  const [rec, setRec] = useState({ type: 'A', host: '@', value: '', priority: 10 });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const b = (k) => ({
    value: rec[k],
    onChange: (e) => setRec((r) => ({ ...r, [k]: e.target.value })),
  });
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`${base}/records`, {
        type: rec.type,
        host: rec.host,
        value: rec.value,
        ...(rec.type === 'MX' ? { priority: Number(rec.priority) } : {}),
      });
      toast.success('Record added. Changes can take up to an hour to show everywhere.');
      onDone();
      onClose();
    } catch (err) {
      setErrors(err.fields ?? {});
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Add a DNS record"
      description="For example to point your domain at a website builder."
    >
      <form onSubmit={save} className="space-y-3">
        <Field label="Type">
          {(a) => (
            <Select {...a} {...b('type')}>
              {['A', 'CNAME', 'MX', 'TXT'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="Host"
          hint="@ means the domain itself; www means www.yourdomain"
          error={errors.host}
        >
          {(a) => <Input {...a} {...b('host')} required />}
        </Field>
        <Field label="Value" error={errors.value}>
          {(a) => <Textarea {...a} rows={2} {...b('value')} required />}
        </Field>
        {rec.type === 'MX' && (
          <Field label="Priority" error={errors.priority}>
            {(a) => <Input {...a} type="number" min={0} max={65535} {...b('priority')} />}
          </Field>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Add record
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function NameserverDialog({ base, current, onClose, onDone }) {
  const [text, setText] = useState(current.join('\n'));
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const nameservers = text
        .split(/[\s,]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      await api.put(`${base}/nameservers`, { nameservers });
      toast.success('Nameservers updated.');
      onDone();
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Change nameservers"
      description="Only do this if another company (for example your web designer’s host or Cloudflare) will manage your DNS. One-click email setup stops working when you move away from ours."
    >
      <form onSubmit={save} className="space-y-3">
        <Field label="Nameservers" hint="One per line, at least two">
          {(a) => (
            <Textarea {...a} rows={4} value={text} onChange={(e) => setText(e.target.value)} />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={busy}>
            Save
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function HowItWorks() {
  const steps = [
    ['Search', 'Type your business name and pick an ending that’s free.'],
    ['Pay', 'Pay by card or bank transfer. Add hosting if you need a website.'],
    ['It’s yours', 'We register it in your name within minutes and tell you when it’s ready.'],
    ['Connect email', 'Click “Connect business email” and we add the records for you.'],
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>How it works</CardTitle>
      </CardHeader>
      <CardContent>
        <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map(([t, d], i) => (
            <li key={t} className="flex gap-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                {i + 1}
              </span>
              <span className="min-w-0 text-sm">
                <span className="block font-medium">{t}</span>
                <span className="text-muted-foreground">{d}</span>
              </span>
            </li>
          ))}
        </ol>
      </CardContent>
      <CardFooter className="text-xs text-muted-foreground">
        Renewals: with auto-renew on we charge your saved card before the renewal date; otherwise we
        send you an invoice to pay.
      </CardFooter>
    </Card>
  );
}

// ------------------------------------------------------------------ before launch

function Waitlist({ offer }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['waitlist', workspace.id, 'domains'];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/waitlist/domains`),
  });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const join = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post(`/w/${workspace.id}/waitlist/domains`, { note: note.trim() || null });
      toast.success('You’re on the list. We’ll email you the day it opens.');
      qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {PERKS.map(([Icon, title, text]) => (
          <div key={title} className="flex gap-3 rounded-xl border bg-card p-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Icon className="size-4" />
            </span>
            <span className="min-w-0">
              <span className="block font-medium">{title}</span>
              <span className="block text-sm text-muted-foreground">{text}</span>
            </span>
          </div>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Be first in line</CardTitle>
          <CardDescription>
            {offer.launchMessage ||
              q.data?.message ||
              'Join the waitlist and we’ll email you the day it opens, with an early-bird discount.'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {q.isLoading ? (
            <Skeleton className="h-20" />
          ) : q.data?.joined ? (
            <p className="flex items-center gap-2 text-sm font-medium text-success">
              <CheckCircle2 className="size-4" /> You’re on the waitlist. We’ll be in touch.
            </p>
          ) : (
            <form onSubmit={join} className="space-y-3">
              <Field label="The domain you’d like" optional hint="For example mybusiness.com.ng">
                {(a) => (
                  <Textarea
                    {...a}
                    rows={2}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={500}
                  />
                )}
              </Field>
              <Button type="submit" disabled={busy}>
                Join the waitlist
              </Button>
            </form>
          )}
        </CardContent>
      </Card>
    </>
  );
}
