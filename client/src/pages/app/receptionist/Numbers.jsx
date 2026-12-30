import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Link } from 'react-router-dom';
import { KeyRound, Phone, PhoneCall, PhoneForwarded, Plus, Search, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { CopyButton } from '@/pages/app/channels/common';
import { ReceptionistTabs, phone } from './common';
import { AiPhoneCard } from './AiPhone';

const COUNTRIES = [
  ['US', 'United States'],
  ['CA', 'Canada'],
  ['GB', 'United Kingdom'],
  ['AU', 'Australia'],
  ['IE', 'Ireland'],
  ['NG', 'Nigeria'],
  ['ZA', 'South Africa'],
  ['KE', 'Kenya'],
  ['NZ', 'New Zealand'],
  ['DE', 'Germany'],
  ['FR', 'France'],
  ['NL', 'Netherlands'],
  ['ES', 'Spain'],
  ['IT', 'Italy'],
  ['SE', 'Sweden'],
  ['BE', 'Belgium'],
  ['PL', 'Poland'],
  ['CH', 'Switzerland'],
  ['BR', 'Brazil'],
  ['MX', 'Mexico'],
  ['SG', 'Singapore'],
  ['PH', 'Philippines'],
  ['JM', 'Jamaica'],
];
const countryName = (c) => COUNTRIES.find(([k]) => k === c)?.[1] ?? c;

/**
 * The business's own Twilio account (D-195): any country Twilio sells numbers in. Paste the Account SID and
 * Auth Token, then use a number already on the account or get a new local one, billed by Twilio.
 */
function OwnTwilio({ workspace, country, onDone, onBack }) {
  const qc = useQueryClient();
  const [sid, setSid] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState(null);
  const [tab, setTab] = useState('existing');
  const [where, setWhere] = useState(country);
  const [areaCode, setAreaCode] = useState('');
  const status = useQuery({
    queryKey: ['twilio-own', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/twilio`),
  });
  const connected = status.data?.connected;
  const mine = useQuery({
    queryKey: ['twilio-own-numbers', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/twilio/numbers`),
    enabled: Boolean(connected),
  });
  const link = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/twilio`, {
        accountSid: sid.trim(),
        authToken: token.trim(),
      }),
    onSuccess: () => {
      setError(null);
      qc.invalidateQueries({ queryKey: ['twilio-own', workspace.id] });
      toast.success('Twilio connected');
    },
    onError: (err) => setError(err.fields?.accountSid ?? err.message),
  });
  const line = useMutation({
    mutationFn: (body) => api.post(`/w/${workspace.id}/receptionist/numbers/connect-twilio`, body),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['twilio-own-numbers', workspace.id] });
      onDone(r);
    },
    onError: (err) => toast.error(err.message),
  });
  if (status.isLoading) return <Skeleton className="h-40" />;
  if (!connected)
    return (
      <div className="space-y-4" data-testid="own-twilio">
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>
            Sign up or sign in at{' '}
            <a
              href="https://console.twilio.com"
              target="_blank"
              rel="noreferrer"
              className="text-primary hover:underline"
            >
              console.twilio.com
            </a>
            .
          </li>
          <li>
            <b>Upgrade</b> the account and add some credit (trial accounts can only call numbers you
            verify).
          </li>
          <li>
            On the Console home page, under <b>Account Info</b>, copy the <b>Account SID</b> and the{' '}
            <b>Auth Token</b> and paste them below.
          </li>
          <li>Then pick a number you already have, or get a new one. We connect it for you.</li>
        </ol>
        <Field label="Account SID" error={error}>
          {(p) => (
            <Input
              {...p}
              autoComplete="off"
              placeholder="AC…"
              value={sid}
              onChange={(e) => setSid(e.target.value)}
            />
          )}
        </Field>
        <Field label="Auth Token">
          {(p) => (
            <Input
              {...p}
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          )}
        </Field>
        <p className="text-xs text-muted-foreground">
          Your number and calls are billed by Twilio to your account, and don’t count against your
          plan. We keep the token encrypted.
        </p>
        <div className="flex flex-wrap justify-between gap-2">
          <Button variant="ghost" onClick={onBack}>
            Back
          </Button>
          <Button
            onClick={() => link.mutate()}
            loading={link.isPending}
            disabled={!/^AC[0-9a-fA-F]{32}$/.test(sid.trim()) || token.trim().length < 16}
          >
            <KeyRound className="size-4" /> Connect Twilio
          </Button>
        </div>
      </div>
    );
  const list = mine.data?.numbers ?? [];
  return (
    <div className="space-y-4" data-testid="own-twilio">
      <Alert variant="success" title="Your Twilio account is connected">
        {status.data.accountSid} · the number and calls are billed by Twilio.
      </Alert>
      <div className="flex gap-2" role="tablist">
        {[
          ['existing', 'A number I already have'],
          ['new', 'A new number'],
        ].map(([k, l]) => (
          <Button
            key={k}
            role="tab"
            aria-selected={tab === k}
            size="sm"
            variant={tab === k ? 'default' : 'outline'}
            onClick={() => setTab(k)}
          >
            {l}
          </Button>
        ))}
      </div>
      {tab === 'existing' ? (
        mine.isLoading ? (
          <Skeleton className="h-24" />
        ) : mine.error ? (
          <Alert variant="danger" title="Couldn’t read your Twilio numbers">
            {mine.error.message}
          </Alert>
        ) : !list.length ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">
            No numbers on this Twilio account yet. Choose <b>A new number</b>, or buy one in the
            Twilio Console (Phone Numbers → Buy a number) and come back.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {list.map((n) => (
              <li key={n.sid} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="font-medium tabular-nums">{phone(n.e164)}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {n.inUse
                      ? 'Already connected here'
                      : n.elsewhere
                        ? 'Answers somewhere else now: using it moves its calls to your assistant'
                        : n.name}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  disabled={n.inUse || line.isPending}
                  loading={line.isPending && line.variables?.sid === n.sid}
                  onClick={() => line.mutate({ sid: n.sid, country: where })}
                >
                  Use this
                </Button>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Country" hint="Any country Twilio sells numbers in.">
            {(p) => (
              <Input
                {...p}
                list="twilio-countries"
                maxLength={2}
                value={where}
                onChange={(e) => setWhere(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
              />
            )}
          </Field>
          <datalist id="twilio-countries">
            {COUNTRIES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </datalist>
          <Field label="Area code" optional hint="Leave empty for any number.">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                value={areaCode}
                onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
              />
            )}
          </Field>
        </div>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        {tab === 'new' && (
          <Button
            onClick={() => line.mutate({ country: where, areaCode: areaCode || null })}
            loading={line.isPending}
            disabled={where.length !== 2}
          >
            <PhoneCall className="size-4" /> Get a {countryName(where)} number on my Twilio
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * The business's own Voicebip account (D-128): paste the API key, we create the webhook
 * signing secret through their API, then get a +234 line billed to their account.
 */
function OwnVoicebip({ workspace, status, areaCode, setAreaCode, onDone, onBack }) {
  const qc = useQueryClient();
  const [apiKey, setApiKey] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState(null);
  const link = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/voicebip`, {
        apiKey: apiKey.trim(),
        ...(secret.trim() ? { signingSecret: secret.trim() } : {}),
      }),
    onSuccess: (r) => {
      setError(null);
      qc.invalidateQueries({ queryKey: ['receptionist', workspace.id] });
      toast.success(
        r.balance
          ? `Voicebip connected · balance ${r.balance.currency} ${r.balance.amount.toLocaleString()}`
          : 'Voicebip connected',
      );
    },
    onError: (err) => setError(err.message),
  });
  const line = useMutation({
    mutationFn: () =>
      api.post(`/w/${workspace.id}/receptionist/numbers/connect-own`, {
        areaCode: areaCode || null,
      }),
    onSuccess: onDone,
    onError: (err) => toast.error(err.message),
  });
  return (
    <div className="space-y-4" data-testid="own-voicebip">
      {!status.connected ? (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            <li>
              Sign in at{' '}
              <a
                href="https://voicebip.ng"
                target="_blank"
                rel="noreferrer"
                className="text-primary hover:underline"
              >
                voicebip.ng
              </a>{' '}
              and open <b>API keys</b>.
            </li>
            <li>Create a key, copy it and paste it below. We do the rest.</li>
          </ol>
          <Field label="Voicebip API key" error={error}>
            {(p) => (
              <Input
                {...p}
                type="password"
                autoComplete="off"
                placeholder="Paste your API key"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            )}
          </Field>
          <details>
            <summary className="cursor-pointer text-sm text-muted-foreground">
              I already have a webhook signing secret
            </summary>
            <div className="mt-2">
              <Field
                label="Signing secret"
                optional
                hint="Leave empty and we’ll create a new one for you."
              >
                {(p) => (
                  <Input
                    {...p}
                    type="password"
                    autoComplete="off"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                )}
              </Field>
            </div>
          </details>
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" onClick={onBack}>
              Back
            </Button>
            <Button
              onClick={() => link.mutate()}
              loading={link.isPending}
              disabled={apiKey.trim().length < 10}
            >
              <KeyRound className="size-4" /> Connect my account
            </Button>
          </div>
        </>
      ) : (
        <>
          <Alert variant="success" title="Your Voicebip account is connected">
            Calls and the number are billed by Voicebip to your account, and don’t count against
            your plan.
          </Alert>
          <Field label="Area code" optional hint="Leave empty for any Nigerian number.">
            {(p) => (
              <Input
                {...p}
                inputMode="numeric"
                placeholder="201"
                value={areaCode}
                onChange={(e) => setAreaCode(e.target.value.replace(/\D/g, '').slice(0, 5))}
              />
            )}
          </Field>
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" onClick={onBack}>
              Back
            </Button>
            <Button onClick={() => line.mutate()} loading={line.isPending}>
              <PhoneCall className="size-4" /> Get a line on my Voicebip account
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** One click: we pick a free number in the business's country and wire it to the assistant. */
function ConnectDialog({ open, onClose, workspace, voicebip }) {
  const qc = useQueryClient();
  const [own, setOwn] = useState(false);
  const [twilio, setTwilio] = useState(false);
  const [country, setCountry] = useState(
    COUNTRIES.some(([k]) => k === workspace.country) ? workspace.country : 'US',
  );
  // D-195: can we give a real line in this country, or should they use their own account?
  const options = useQuery({
    queryKey: ['line-options', workspace.id, country],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist/numbers/options?country=${country}`),
    enabled: open,
  });
  const uncovered = Boolean(options.data?.uncovered);
  const twilioOk = options.data?.own?.twilio?.allowed !== false;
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
  if (twilio)
    return (
      <Dialog
        open={open}
        onClose={onClose}
        title="Use my own Twilio account"
        description="A local number in your country on your own Twilio account. You pay Twilio directly."
      >
        <OwnTwilio
          workspace={workspace}
          country={country}
          onDone={finish}
          onBack={() => setTwilio(false)}
        />
      </Dialog>
    );
  if (own)
    return (
      <Dialog
        open={open}
        onClose={onClose}
        title="Use my own Voicebip account"
        description="Nigerian (+234) numbers on your own Voicebip account. You pay Voicebip directly."
      >
        <OwnVoicebip
          workspace={workspace}
          status={voicebip}
          areaCode={areaCode}
          setAreaCode={setAreaCode}
          onDone={finish}
          onBack={() => setOwn(false)}
        />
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
          {uncovered && twilioOk ? (
            <Button onClick={() => setTwilio(true)}>
              <KeyRound className="size-4" /> Use my own Twilio
            </Button>
          ) : (
            <Button
              onClick={() => connect.mutate()}
              loading={connect.isPending}
              disabled={choose.isPending || uncovered}
            >
              <PhoneCall className="size-4" /> Get my number
            </Button>
          )}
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
      {uncovered && (
        <Alert className="mt-4" title={`We don’t have ${countryName(country)} numbers yet`}>
          You can still get a local line today: connect your own Twilio account (about 5 minutes)
          and use a number you already have there, or get a new one. Twilio bills you directly; the
          AI answers exactly the same way.
        </Alert>
      )}
      {!uncovered && (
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
      )}
      {twilioOk && !uncovered && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
          <p className="min-w-0 text-sm text-muted-foreground">
            Have a Twilio account, or a number on Twilio already? Use it and pay Twilio directly.
          </p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => setTwilio(true)}>
            <KeyRound className="size-4" /> Use my own Twilio
          </Button>
        </div>
      )}
      <details className="mt-4 rounded-lg border border-border p-3 text-sm">
        <summary className="cursor-pointer font-medium">
          Use the business number I already have
        </summary>
        <ul className="mt-2 list-disc space-y-2 pl-5 text-muted-foreground">
          <li>
            <b className="text-foreground">Any phone (mobile, landline, office system):</b> keep it.
            Get an AI line here first, then forward the calls you don’t answer to it with the codes
            under <b>Keep your number: forward it</b>. Customers still call your usual number. Pick
            an AI line in {countryName(country)} so forwarding stays a local call.
          </li>
          {twilioOk && (
            <li>
              <b className="text-foreground">Your number is on Twilio:</b> the assistant can answer
              it directly.{' '}
              <button type="button" className="underline" onClick={() => setTwilio(true)}>
                Use my own Twilio
              </button>
              , then <b>A number I already have</b>.
            </li>
          )}
          {voicebip?.allowed && country === 'NG' && (
            <li>
              <b className="text-foreground">Your number is on Voicebip:</b>{' '}
              <button type="button" className="underline" onClick={() => setOwn(true)}>
                Use my own Voicebip
              </button>
              .
            </li>
          )}
          {twilioOk && (
            <li>
              <b className="text-foreground">Move it for good:</b> most phone companies let you move
              (“port”) a number to Twilio. In Twilio open <b>Phone Numbers → Port &amp; Host</b>;
              once it arrives, connect it the Twilio way above.
            </li>
          )}
        </ul>
      </details>
      {voicebip?.allowed && country === 'NG' && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
          <p className="min-w-0 text-sm text-muted-foreground">
            Have a Voicebip account? Use your own key and pay Voicebip directly.
          </p>
          <Button variant="outline" size="sm" className="shrink-0" onClick={() => setOwn(true)}>
            <KeyRound className="size-4" /> Use my own Voicebip
          </Button>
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
  const [unlinking, setUnlinking] = useState(false);
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const q = useQuery({
    queryKey: ['receptionist', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/receptionist`),
  });
  const unlink = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/receptionist/voicebip`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['receptionist', workspace.id] });
      setUnlinking(false);
      toast.success('Voicebip account disconnected');
    },
    onError: (err) => {
      setUnlinking(false);
      toast.error(err.message);
    },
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
      <AiPhoneCard workspace={workspace} canManage={canManage} />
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
                          {n.ownAccount && (
                            <Badge variant="outline">
                              Your {n.provider === 'twilio' ? 'Twilio' : 'Voicebip'} account
                            </Badge>
                          )}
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
              {q.data.voicebip?.connected && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm">
                  <span className="min-w-0 text-muted-foreground">
                    Your own Voicebip account is connected
                    {q.data.voicebip.status === 'error' ? ' (needs attention)' : ''}.
                  </span>
                  {canManage && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="shrink-0"
                      onClick={() => setUnlinking(true)}
                    >
                      Disconnect
                    </Button>
                  )}
                </div>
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
      {buying && (
        <ConnectDialog
          open
          onClose={() => setBuying(false)}
          workspace={workspace}
          voicebip={q.data?.voicebip}
        />
      )}
      <ConfirmDialog
        open={unlinking}
        onClose={() => setUnlinking(false)}
        onConfirm={() => unlink.mutate()}
        loading={unlink.isPending}
        destructive
        title="Disconnect your Voicebip account?"
        description="Release the lines on your Voicebip account first. Your key is removed from here; nothing changes in Voicebip."
        confirmLabel="Disconnect"
      />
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
