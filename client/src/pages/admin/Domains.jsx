import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, ExternalLink, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatMoney, timeAgo } from '@/lib/utils';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Alert, Badge, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Table, THead, TBody, TR, TH, TD } from '@/components/ui/table';
import { SecretField, useGroup } from './Settings';

const RC = 'https://www.resellerclub.com';

/**
 * The setup guide, written for a non-technical admin. `done` maps to setupStatus() steps; steps
 * without a flag are things only the admin can confirm (topping up, the IP allow-list).
 */
const GUIDE = [
  {
    title: 'Create a free ResellerClub reseller account',
    text: 'Sign up as a reseller (it’s free; you only pay for what you sell). Choose the region closest to your customers. Your Reseller ID is shown at the top of the control panel after you log in.',
    link: [RC, 'Open ResellerClub'],
  },
  {
    title: 'Add money to your ResellerClub balance',
    text: 'ResellerClub is prepaid. In the control panel go to Billing → Add Funds and top up by card. Every time a business pays you for a domain, we buy it from this balance; you keep the difference. If the balance runs low, orders wait and you get an alert; they finish by themselves after you top up.',
  },
  {
    title: 'Copy your Reseller ID and API key',
    text: 'In the control panel open Settings → API. Generate an API key and paste it below together with your Reseller ID.',
    done: 'account',
  },
  {
    title: 'Allow this server’s IP address',
    text: 'On the same Settings → API page, add your server’s public IP address to the allowed list (on Hostinger: hPanel → your website → Server details / IP address). ResellerClub refuses API calls from other addresses.',
  },
  {
    title: 'Copy your DNS nameservers',
    text: 'In the control panel open Settings → Branding / Personalize nameservers (or any domain’s DNS page) and copy the nameservers (they look like dns1.xxxx.com). Paste at least two below. New domains use them, which lets us add email records in one click.',
    done: 'nameservers',
  },
  {
    title: 'Get your hosting plan IDs (only if you sell hosting)',
    text: 'In the control panel open Products → Single Domain Linux Hosting → pricing. Each plan has a plan ID number. Put it next to the matching plan on the Prices tab. Leave hosting switched off if you only sell domains.',
    done: 'hostingPlans',
  },
  {
    title: 'Test in sandbox mode',
    text: 'Keep “Use the test server” on, save, and press Test. You should see your test balance. ResellerClub gives you separate demo login details for the test server (ask their support if you don’t have them).',
  },
  {
    title: 'Set your selling prices',
    text: 'On the Prices tab set what businesses pay per year for each ending (.com, .com.ng …) in Naira and Dollars. Check ResellerClub’s cost price first so your price leaves you a margin.',
    done: 'prices',
  },
  {
    title: 'Go live and open sales',
    text: 'Switch off “Use the test server”, save, test once more, then turn on “Open sales”. The Domains & Hosting page in every business’s dashboard switches from the waiting list to search-and-buy, and the “Soon” badge disappears.',
    done: 'selling',
  },
];

const STATUS_VARIANT = {
  active: 'success',
  pending_payment: 'secondary',
  waiting_funds: 'warning',
  failed: 'danger',
  expired: 'danger',
};

/** Admin → Domains & Hosting (D-116): ResellerClub setup guide, prices, orders and the waitlist. */
export default function AdminDomains() {
  const [tab, setTab] = useState('setup');
  const s = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.get('/admin/settings') });
  const d = useQuery({ queryKey: ['admin-domains'], queryFn: () => api.get('/admin/domains') });
  const attention = (d.data?.counts?.waiting_funds ?? 0) + (d.data?.counts?.failed ?? 0);
  return (
    <div>
      <PageHeader
        title="Domains & Hosting"
        description="Resell domains and hosting through ResellerClub. Businesses pay you; we buy from your ResellerClub balance automatically."
      />
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'setup', label: 'Setup' },
          { value: 'prices', label: 'Prices' },
          { value: 'orders', label: attention ? `Orders (${attention})` : 'Orders' },
          { value: 'waitlist', label: 'Waitlist' },
        ]}
      />
      {s.isError || d.isError ? (
        <ErrorState error={s.error ?? d.error} onRetry={() => (s.refetch(), d.refetch())} />
      ) : s.isLoading || d.isLoading ? (
        <Skeleton className="h-96" />
      ) : tab === 'setup' ? (
        <Setup settings={s.data.settings} secrets={s.data.secrets} status={d.data.setup} />
      ) : tab === 'prices' ? (
        <Prices settings={s.data.settings} />
      ) : tab === 'orders' ? (
        <Orders data={d.data} />
      ) : (
        <Waitlist />
      )}
    </div>
  );
}

function Setup({ settings, secrets, status }) {
  const qc = useQueryClient();
  const g = useGroup('domains', settings.domains);
  const [domain, setDomain] = useState('');
  const [result, setResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const rc = g.values.resellerclub ?? {};
  const doneCount = GUIDE.filter((x) => x.done && status.steps[x.done]).length;
  const total = GUIDE.filter((x) => x.done).length;

  const save = async (e) => {
    await g.save(e, (v) => ({
      provider: v.provider,
      selling: Boolean(v.selling),
      privacy: v.privacy !== false,
      renewDaysBefore: Number(v.renewDaysBefore ?? 30),
      launchMessage: v.launchMessage ?? '',
      resellerclub: {
        resellerId: String(v.resellerclub?.resellerId ?? ''),
        sandbox: Boolean(v.resellerclub?.sandbox),
        hostingRegion: v.resellerclub?.hostingRegion || 'us',
        nameservers: (v.resellerclub?.nameservers ?? []).map((x) => x.trim()).filter(Boolean),
        lowBalance: Number(v.resellerclub?.lowBalance ?? 0),
      },
    }));
    qc.invalidateQueries({ queryKey: ['admin-domains'] });
  };
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      setResult(await api.post('/admin/domains/test', domain ? { domain } : {}));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <Card className="h-fit">
        <CardHeader>
          <CardTitle>How to set up ResellerClub</CardTitle>
          <CardDescription>
            {doneCount} of {total} checks done. Follow the steps in order; it takes about 20 minutes
            plus the time to top up.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="space-y-4">
            {GUIDE.map((step, i) => {
              const ok = step.done ? status.steps[step.done] : null;
              return (
                <li key={step.title} className="flex gap-3">
                  <span className="mt-0.5 shrink-0">
                    {ok ? (
                      <CheckCircle2 className="size-5 text-success" aria-label="Done" />
                    ) : (
                      <span className="grid size-5 place-items-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
                        {i + 1}
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium">{step.title}</span>
                    <span className="text-muted-foreground">{step.text}</span>
                    {step.link && (
                      <a
                        href={step.link[0]}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 flex items-center gap-1 font-medium text-primary underline"
                      >
                        {step.link[1]} <ExternalLink className="size-3" />
                      </a>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      <div className="space-y-6">
        <Card>
          <form onSubmit={save}>
            <CardHeader>
              <CardTitle>Connection</CardTitle>
              <CardDescription>
                Demo Mode simulates purchases so you can try the whole flow without spending money.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field label="Registrar">
                {(a) => (
                  <Select {...a} {...g.bind('provider')}>
                    <option value="demo">Demo (no real purchases)</option>
                    <option value="resellerclub">ResellerClub</option>
                  </Select>
                )}
              </Field>
              {g.values.provider === 'resellerclub' && (
                <>
                  <Field label="Reseller ID" error={g.errors['resellerclub.resellerId']}>
                    {(a) => (
                      <Input
                        {...a}
                        {...g.bind('resellerclub.resellerId')}
                        inputMode="numeric"
                        placeholder="123456"
                      />
                    )}
                  </Field>
                  <SecretField
                    secretKey="domains.resellerclub.apiKey"
                    label="ResellerClub API key"
                    status={secrets['domains.resellerclub.apiKey']}
                  />
                  <div className="flex items-center justify-between gap-4">
                    <span className="min-w-0 text-sm">
                      <span className="block font-medium">Use the test server</span>
                      <span className="text-muted-foreground">
                        Nothing is really bought. Turn off to go live.
                      </span>
                    </span>
                    <Switch
                      checked={Boolean(rc.sandbox)}
                      onChange={(v) => g.setPath('resellerclub.sandbox', v)}
                      label="Use the test server"
                    />
                  </div>
                  <Field
                    label="Nameservers"
                    hint="One per line, from your ResellerClub control panel"
                    error={
                      Object.entries(g.errors).find(([k]) =>
                        k.startsWith('resellerclub.nameservers'),
                      )?.[1]
                    }
                  >
                    {(a) => (
                      <Textarea
                        {...a}
                        rows={3}
                        value={(rc.nameservers ?? []).join('\n')}
                        onChange={(e) =>
                          g.setPath('resellerclub.nameservers', e.target.value.split(/\n/))
                        }
                        placeholder={'dns1.example.com\ndns2.example.com'}
                      />
                    )}
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Hosting region" hint="us, uk, in … (where hosting servers are)">
                      {(a) => (
                        <Input {...a} {...g.bind('resellerclub.hostingRegion')} maxLength={2} />
                      )}
                    </Field>
                    <Field
                      label="Warn me when the balance is below"
                      hint="In your ResellerClub currency"
                    >
                      {(a) => (
                        <Input
                          {...a}
                          type="number"
                          min={0}
                          {...g.bind('resellerclub.lowBalance', { type: 'number' })}
                        />
                      )}
                    </Field>
                  </div>
                </>
              )}
              <div className="flex items-center justify-between gap-4">
                <span className="min-w-0 text-sm">
                  <span className="block font-medium">Hide owner details (privacy protection)</span>
                  <span className="text-muted-foreground">Where the domain ending allows it.</span>
                </span>
                <Switch
                  checked={g.values.privacy !== false}
                  onChange={(v) => g.setPath('privacy', v)}
                  label="Privacy protection"
                />
              </div>
              <Field label="Send renewal invoices this many days before expiry">
                {(a) => (
                  <Input
                    {...a}
                    type="number"
                    min={1}
                    max={90}
                    {...g.bind('renewDaysBefore', { type: 'number' })}
                  />
                )}
              </Field>
              <Field label="Message on the waitlist page" optional>
                {(a) => <Textarea {...a} rows={2} {...g.bind('launchMessage')} />}
              </Field>
              <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                <span className="min-w-0 text-sm">
                  <span className="block font-medium">Open sales</span>
                  <span className="text-muted-foreground">
                    Businesses can search and buy. Off shows the waiting list.
                  </span>
                </span>
                <Switch
                  checked={Boolean(g.values.selling)}
                  onChange={(v) => g.setPath('selling', v)}
                  label="Open sales"
                />
              </div>
            </CardContent>
            <CardFooter>
              <Button type="submit" loading={g.saving}>
                Save
              </Button>
            </CardFooter>
          </form>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Test the connection</CardTitle>
            <CardDescription>Save first. Shows your balance and checks a name.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Input
                className="min-w-0 flex-1"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="example.com.ng"
                aria-label="Domain to check"
              />
              <Button onClick={test} loading={testing} variant="outline" className="shrink-0">
                Test
              </Button>
            </div>
            {result && (
              <div className="rounded-lg border bg-muted/40 p-3 text-sm">
                <p className="font-medium text-success">
                  Connected ({result.provider}){result.message ? ` · ${result.message}` : ''}
                </p>
                {result.balance != null && (
                  <p className={result.lowBalance ? 'font-medium text-warning' : undefined}>
                    Balance: {result.balance} {result.currency ?? ''}
                    {result.lowBalance && ' · low, top up soon'}
                  </p>
                )}
                {result.check?.map((c) => (
                  <p key={c.domain}>
                    {c.domain}: {c.available ? 'available' : 'taken'}
                  </p>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

const money = (minor) => (Number(minor ?? 0) / 100).toString();
const minor = (v) => Math.max(0, Math.round(Number(v || 0) * 100));

function Prices({ settings }) {
  const g = useGroup('domains', settings.domains);
  const tlds = g.values.tlds ?? [];
  const hosting = g.values.hosting ?? { enabled: false, plans: [] };
  const setTld = (i, path, v) =>
    g.setPath(
      'tlds',
      tlds.map((t, j) => (j === i ? setIn(t, path, v) : t)),
    );
  const setPlan = (i, path, v) =>
    g.setPath(
      'hosting.plans',
      hosting.plans.map((p, j) => (j === i ? setIn(p, path, v) : p)),
    );
  const save = (e) =>
    g.save(e, (v) => ({
      tlds: (v.tlds ?? []).filter((t) => t.tld),
      hosting: { ...v.hosting, plans: (v.hosting?.plans ?? []).filter((p) => p.key) },
    }));

  return (
    <form onSubmit={save} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Domain prices (per year)</CardTitle>
          <CardDescription>
            What businesses pay you. Set each above ResellerClub’s cost so you keep a margin.
            Businesses see the price in their billing currency.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="hidden grid-cols-[minmax(0,1fr)_repeat(4,minmax(0,1fr))_2.25rem] gap-2 text-xs font-medium text-muted-foreground sm:grid">
            <span>Ending</span>
            <span>Register ₦</span>
            <span>Renew ₦</span>
            <span>Register $</span>
            <span>Renew $</span>
            <span />
          </div>
          {tlds.map((t, i) => (
            <div
              key={i}
              className="grid grid-cols-2 gap-2 rounded-lg border p-2 sm:grid-cols-[minmax(0,1fr)_repeat(4,minmax(0,1fr))_2.25rem] sm:border-0 sm:p-0"
            >
              <Input
                aria-label="Ending"
                value={t.tld}
                onChange={(e) => setTld(i, 'tld', e.target.value.replace(/^\./, ''))}
                placeholder="com.ng"
              />
              {[
                ['register.NGN', 'Register price in Naira'],
                ['renew.NGN', 'Renew price in Naira'],
                ['register.USD', 'Register price in Dollars'],
                ['renew.USD', 'Renew price in Dollars'],
              ].map(([path, label]) => (
                <Input
                  key={path}
                  aria-label={`${label} for .${t.tld}`}
                  type="number"
                  min={0}
                  step="0.01"
                  value={money(getIn(t, path))}
                  onChange={(e) => setTld(i, path, minor(e.target.value))}
                />
              ))}
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove .${t.tld}`}
                onClick={() =>
                  g.setPath(
                    'tlds',
                    tlds.filter((_, j) => j !== i),
                  )
                }
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              g.setPath('tlds', [
                ...tlds,
                { tld: '', register: { NGN: 0, USD: 0 }, renew: { NGN: 0, USD: 0 } },
              ])
            }
          >
            <Plus className="size-4" /> Add an ending
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Hosting plans (per month)</CardTitle>
          <CardDescription>
            Single Domain Linux Hosting from ResellerClub. The plan ID comes from your ResellerClub
            control panel (step 6 of the setup guide).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">Sell hosting</span>
            <Switch
              checked={Boolean(hosting.enabled)}
              onChange={(v) => g.setPath('hosting.enabled', v)}
              label="Sell hosting"
            />
          </div>
          {hosting.enabled &&
            hosting.plans.map((p, i) => (
              <fieldset key={i} className="grid min-w-0 gap-3 rounded-lg border p-3 sm:grid-cols-2">
                <Field label="Name">
                  {(a) => (
                    <Input
                      {...a}
                      value={p.name}
                      onChange={(e) => setPlan(i, 'name', e.target.value)}
                    />
                  )}
                </Field>
                <Field label="ResellerClub plan ID">
                  {(a) => (
                    <Input
                      {...a}
                      value={p.planId}
                      inputMode="numeric"
                      onChange={(e) => setPlan(i, 'planId', e.target.value.trim())}
                    />
                  )}
                </Field>
                <Field label="Price per month ₦">
                  {(a) => (
                    <Input
                      {...a}
                      type="number"
                      min={0}
                      step="0.01"
                      value={money(p.monthly?.NGN)}
                      onChange={(e) => setPlan(i, 'monthly.NGN', minor(e.target.value))}
                    />
                  )}
                </Field>
                <Field label="Price per month $">
                  {(a) => (
                    <Input
                      {...a}
                      type="number"
                      min={0}
                      step="0.01"
                      value={money(p.monthly?.USD)}
                      onChange={(e) => setPlan(i, 'monthly.USD', minor(e.target.value))}
                    />
                  )}
                </Field>
                <Field label="What’s included" className="sm:col-span-2">
                  {(a) => (
                    <Input
                      {...a}
                      value={p.features ?? ''}
                      onChange={(e) => setPlan(i, 'features', e.target.value)}
                    />
                  )}
                </Field>
              </fieldset>
            ))}
        </CardContent>
      </Card>
      <Button type="submit" loading={g.saving}>
        Save prices
      </Button>
    </form>
  );
}

function getIn(obj, path) {
  return path.split('.').reduce((o, k) => o?.[k], obj);
}
function setIn(obj, path, value) {
  const [k, ...rest] = path.split('.');
  return { ...obj, [k]: rest.length ? setIn(obj?.[k] ?? {}, rest.join('.'), value) : value };
}

function Orders({ data }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState('');
  const list = useQuery({
    queryKey: ['admin-domains', filter],
    queryFn: () => api.get(`/admin/domains${filter ? `?status=${filter}` : ''}`),
    initialData: filter ? undefined : data,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-domains'] });
  const retry = async (id) => {
    setBusy(id);
    try {
      const r = await api.post(`/admin/domains/orders/${id}/retry`);
      toast[r.service.status === 'active' ? 'success' : 'message'](
        r.service.status === 'active'
          ? 'Done: it’s active now.'
          : r.service.lastError || 'Still waiting.',
      );
      refresh();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy('');
    }
  };
  const retryAll = async () => {
    setBusy('all');
    try {
      const r = await api.post('/admin/domains/retry-waiting');
      toast.success(`Tried ${r.tried ?? 0} waiting order(s); ${r.done ?? 0} went through.`);
      refresh();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy('');
    }
  };
  const c = data.counts ?? {};
  return (
    <div className="space-y-4">
      {(c.waiting_funds ?? 0) > 0 && (
        <Alert
          variant="warning"
          title={`${c.waiting_funds} paid order(s) are waiting for your ResellerClub balance`}
          action={
            <Button size="sm" loading={busy === 'all'} onClick={retryAll}>
              I’ve topped up: retry now
            </Button>
          }
        >
          Top up in ResellerClub (Billing → Add Funds). They also retry by themselves every 15
          minutes.
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          className="w-auto"
          aria-label="Filter orders"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">All orders</option>
          <option value="attention">Needs attention</option>
          <option value="active">Active</option>
          <option value="pending_payment">Not paid yet</option>
          <option value="expired">Expired</option>
        </Select>
        <span className="text-sm text-muted-foreground">
          {c.active ?? 0} active · {c.pending_payment ?? 0} unpaid
        </span>
      </div>
      <Card>
        {list.isLoading ? (
          <Skeleton className="h-40" />
        ) : !list.data?.services?.length ? (
          <CardContent className="p-6 text-sm text-muted-foreground">No orders yet.</CardContent>
        ) : (
          <Table>
            <THead>
              <TR>
                <TH>Domain</TH>
                <TH>Business</TH>
                <TH>Status</TH>
                <TH>Price</TH>
                <TH>Expires</TH>
                <TH />
              </TR>
            </THead>
            <TBody>
              {list.data.services.map((s) => (
                <TR key={s.id}>
                  <TD className="max-w-56 break-all">
                    <span className="font-medium">{s.domain}</span>
                    <span className="block text-xs text-muted-foreground">
                      {s.kind === 'hosting' ? `Hosting (${s.plan})` : 'Domain'} ·{' '}
                      {timeAgo(s.createdAt)}
                    </span>
                    {s.lastError && (
                      <span className="block text-xs text-danger">{s.lastError}</span>
                    )}
                  </TD>
                  <TD>{s.workspace}</TD>
                  <TD>
                    <Badge variant={STATUS_VARIANT[s.status] ?? 'default'}>{s.statusLabel}</Badge>
                  </TD>
                  <TD>{formatMoney(s.price, s.currency)}</TD>
                  <TD>{s.expiresAt ? formatDate(s.expiresAt) : '—'}</TD>
                  <TD>
                    {['waiting_funds', 'failed', 'paid'].includes(s.status) && (
                      <Button
                        size="sm"
                        variant="outline"
                        loading={busy === s.id}
                        onClick={() => retry(s.id)}
                      >
                        Retry
                      </Button>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function Waitlist() {
  const list = useQuery({
    queryKey: ['admin-waitlist', 'domains'],
    queryFn: () => api.get('/admin/waitlist/domains'),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Waitlist {list.data && <Badge>{list.data.total}</Badge>}</CardTitle>
        <CardDescription>
          Businesses who asked to be told when Domains & Hosting opens.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {list.isLoading ? (
          <Skeleton className="h-24" />
        ) : !list.data?.entries?.length ? (
          <p className="text-sm text-muted-foreground">Nobody yet.</p>
        ) : (
          <ul className="divide-y text-sm">
            {list.data.entries.map((e, i) => (
              <li key={i} className="flex flex-wrap gap-x-3 py-2">
                <span className="font-medium">{e.workspace}</span>
                <span className="text-muted-foreground">{e.email}</span>
                {e.note && <span className="min-w-0 break-words">“{e.note}”</span>}
                <span className="ml-auto text-xs text-muted-foreground">
                  {timeAgo(e.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
