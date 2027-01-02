import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, Upload } from 'lucide-react';
import { api } from '@/lib/api';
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

const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
function set(obj, path, value) {
  const keys = path.split('.');
  const out = structuredClone(obj);
  let cur = out;
  keys.slice(0, -1).forEach((k) => {
    cur[k] ??= {};
    cur = cur[k];
  });
  cur[keys.at(-1)] = value;
  return out;
}

/** Form state for one settings group, saved with PUT /admin/settings/:group. */
export function useGroup(group, initial) {
  const qc = useQueryClient();
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setValues(initial);
  }, [initial]);
  const save = async (e, pick) => {
    e?.preventDefault();
    setSaving(true);
    setErrors({});
    try {
      await api.put(`/admin/settings/${group}`, pick ? pick(values) : values);
      toast.success('Settings saved');
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
      qc.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (err) {
      setErrors(err.fields ?? {});
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const bind = (path, { type = 'text' } = {}) => ({
    value: get(values, path) ?? '',
    invalid: Boolean(errors[path]),
    onChange: (e) =>
      setValues((v) => set(v, path, type === 'number' ? Number(e.target.value) : e.target.value)),
  });
  return {
    values,
    setValues,
    errors,
    saving,
    save,
    bind,
    setPath: (p, v) => setValues((s) => set(s, p, v)),
  };
}

export function SecretField({ secretKey, label, status, hint }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async (v) => {
    setSaving(true);
    try {
      await api.put(`/admin/secrets/${secretKey}`, { value: v });
      toast.success(v ? 'Secret saved (encrypted)' : 'Secret removed');
      setEditing(false);
      setValue('');
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
      qc.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Field label={label} hint={hint}>
      {(a) =>
        editing ? (
          <div className="flex gap-2">
            <Input
              {...a}
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoComplete="off"
              autoFocus
              placeholder="Paste the secret"
            />
            <Button onClick={() => save(value)} loading={saving} disabled={!value}>
              Save
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span
              id={a.id}
              className="inline-flex h-10 min-w-0 flex-1 items-center gap-2 rounded-lg border border-dashed border-input px-3 font-mono text-sm text-muted-foreground"
            >
              <KeyRound className="size-4 shrink-0" aria-hidden />
              {status?.set ? status.masked : 'Not set'}
            </span>
            <Button variant="outline" onClick={() => setEditing(true)}>
              {status?.set ? 'Replace' : 'Add'}
            </Button>
            {status?.set && (
              <Button variant="ghost" onClick={() => save('')} loading={saving}>
                Remove
              </Button>
            )}
          </div>
        )
      }
    </Field>
  );
}

export function TestResult({ result }) {
  if (!result) return null;
  return result.ok ? (
    <Alert
      variant="success"
      title={result.isMock ? 'Captured by the Demo Mode outbox' : `Sent via ${result.driver}`}
    >
      {result.detail}
    </Alert>
  ) : (
    <Alert variant="danger" title="Test failed">
      <span className="block break-words">{result.error}</span>
      {result.hint && <span className="mt-2 block break-words font-medium">{result.hint}</span>}
    </Alert>
  );
}

function BrandingTab({ settings }) {
  const g = useGroup('branding', settings.branding);
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(null);
  const upload = async (kind, file) => {
    if (!file) return;
    setUploading(kind);
    try {
      const r = await api(`/admin/branding/upload?kind=${kind}`, {
        method: 'POST',
        body: file,
        raw: true,
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Filename': file.name,
        },
      });
      g.setPath(kind, r.url);
      qc.invalidateQueries({ queryKey: ['bootstrap'] });
      toast.success('Uploaded');
    } catch (e) {
      toast.error(e.message);
    } finally {
      setUploading(null);
    }
  };
  const v = g.values;
  return (
    <form onSubmit={g.save} className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <Card>
        <CardHeader>
          <CardTitle>Brand</CardTitle>
          <CardDescription>
            Used everywhere: dashboard, emails, marketing site and the widget badge. Rename the
            platform in one step here.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Platform name" error={g.errors.name}>
            {(a) => <Input {...a} {...g.bind('name')} />}
          </Field>
          <Field label="Tagline" error={g.errors.tagline}>
            {(a) => <Input {...a} {...g.bind('tagline')} />}
          </Field>
          {['primaryColor', 'accentColor'].map((k) => (
            <Field
              key={k}
              label={k === 'primaryColor' ? 'Primary colour' : 'Accent colour'}
              error={g.errors[k]}
            >
              {(a) => (
                <div className="flex gap-2">
                  <input
                    type="color"
                    aria-label={`${k} picker`}
                    value={v[k] || '#000000'}
                    onChange={(e) => g.setPath(k, e.target.value)}
                    className="h-10 w-12 cursor-pointer rounded-lg border border-input bg-card p-1"
                  />
                  <Input {...a} {...g.bind(k)} className="font-mono" />
                </div>
              )}
            </Field>
          ))}
          {[
            ['logoUrl', 'Logo (light backgrounds)'],
            ['logoDarkUrl', 'Logo (dark backgrounds)'],
            ['faviconUrl', 'Favicon'],
          ].map(([k, label]) => (
            <Field
              key={k}
              label={label}
              hint="PNG, JPG, WebP or SVG up to 2 MB"
              className="sm:col-span-2"
            >
              {(a) => (
                <div className="flex items-center gap-3">
                  <span className="grid h-12 w-24 shrink-0 place-items-center overflow-hidden rounded-lg border border-border bg-muted">
                    {v[k] ? (
                      <img src={v[k]} alt="" className="max-h-10 max-w-20 object-contain" />
                    ) : (
                      <span className="text-xs text-muted-foreground">None</span>
                    )}
                  </span>
                  <input
                    id={a.id}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon"
                    className="sr-only"
                    onChange={(e) => upload(k, e.target.files?.[0])}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    loading={uploading === k}
                    onClick={() => document.getElementById(a.id).click()}
                  >
                    <Upload /> Upload
                  </Button>
                  {v[k] && (
                    <Button variant="ghost" size="sm" onClick={() => g.setPath(k, '')}>
                      Remove
                    </Button>
                  )}
                </div>
              )}
            </Field>
          ))}
          <Field label="Support email" error={g.errors.supportEmail}>
            {(a) => <Input {...a} {...g.bind('supportEmail')} type="email" />}
          </Field>
          <Field label="Support WhatsApp" error={g.errors.supportWhatsapp}>
            {(a) => <Input {...a} {...g.bind('supportWhatsapp')} placeholder="+234…" />}
          </Field>
          <Field label="Default currency">
            {(a) => (
              <Select {...a} {...g.bind('defaultCurrency')}>
                <option value="NGN">NGN (₦)</option>
                <option value="USD">USD ($)</option>
              </Select>
            )}
          </Field>
          <Field label="Default locale">
            {(a) => <Input {...a} {...g.bind('defaultLocale')} />}
          </Field>
          <Field label="Legal entity" hint="Shown in footers and legal pages">
            {(a) => <Input {...a} {...g.bind('legalEntity')} />}
          </Field>
          <Field label="Address">{(a) => <Input {...a} {...g.bind('address')} />}</Field>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save branding
          </Button>
        </CardFooter>
      </Card>
      <Card className="h-fit lg:sticky lg:top-20">
        <CardHeader>
          <CardTitle>Preview</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4" style={{ '--primary': v.primaryColor }}>
          <div className="flex items-center gap-2 font-semibold">
            {v.logoUrl ? (
              <img src={v.logoUrl} alt="" className="h-8" />
            ) : (
              <span
                className="grid h-8 w-8 place-items-center rounded-lg text-white"
                style={{ background: v.primaryColor }}
              >
                {(v.name || '?')[0]}
              </span>
            )}
            {!v.logoUrl && v.name}
          </div>
          <div className="rounded-xl border border-border p-3 text-sm">
            <p className="font-medium">Welcome to {v.name || 'your platform'}</p>
            <p className="text-muted-foreground">{v.tagline}</p>
            <button
              type="button"
              className="mt-3 rounded-lg px-3 py-1.5 text-sm font-semibold text-white"
              style={{ background: v.primaryColor }}
            >
              Primary button
            </button>
            <span
              className="ml-2 inline-block h-3 w-3 rounded-full align-middle"
              style={{ background: v.accentColor }}
              aria-label="Accent colour"
            />
          </div>
        </CardContent>
      </Card>
    </form>
  );
}

const EMAIL_GUIDES = {
  auto: 'Uses the mock outbox while no provider is configured (Demo Mode). Pick a provider below to go live.',
  mock: 'Never delivers. Every email is captured in Logs → Emails with a preview. Good for testing.',
  smtp: 'Works with Hostinger email, Zoho, Gmail (app password) or any SMTP server. Port 465 = SSL, 587 = STARTTLS.',
  resend: 'Create an API key at resend.com → API Keys, and verify your sending domain there.',
  brevo: 'Brevo → SMTP & API → API keys. Verify your sender domain in Brevo first.',
  ses: 'Create an IAM user with ses:SendEmail, verify your domain in the SES console and leave the sandbox.',
  mailgun:
    'Use your sending domain (e.g. mg.yourdomain.com). EU accounts use https://api.eu.mailgun.net/v3.',
  postmark: 'Postmark → Server → API Tokens. Use the "outbound" message stream for system email.',
};

function EmailTab({ settings, secrets, drivers }) {
  const g = useGroup('email', settings.email);
  const [to, setTo] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState(null);
  const d = g.values.driver;
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      setResult(
        await api.post('/admin/settings/email/test', { to, driver: d === 'auto' ? undefined : d }),
      );
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="space-y-6">
      <Card>
        <form onSubmit={g.save}>
          <CardHeader>
            <CardTitle>System email</CardTitle>
            <CardDescription>
              Sign-up confirmations, password resets, invitations and alerts.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Provider" className="sm:col-span-2" hint={EMAIL_GUIDES[d]}>
              {(a) => (
                <Select {...a} {...g.bind('driver')}>
                  <option value="auto">Automatic (Demo Mode until configured)</option>
                  {drivers.map((x) => (
                    <option key={x} value={x}>
                      {x === 'ses'
                        ? 'Amazon SES'
                        : x === 'smtp'
                          ? 'SMTP (Nodemailer)'
                          : x[0].toUpperCase() + x.slice(1)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="From name" error={g.errors.fromName}>
              {(a) => <Input {...a} {...g.bind('fromName')} />}
            </Field>
            <Field label="From email" error={g.errors.fromEmail}>
              {(a) => <Input {...a} {...g.bind('fromEmail')} type="email" />}
            </Field>
            <Field label="Reply-to" error={g.errors.replyTo} optional>
              {(a) => <Input {...a} {...g.bind('replyTo')} type="email" />}
            </Field>
            {d === 'smtp' && (
              <>
                <Field label="SMTP host">
                  {(a) => (
                    <Input {...a} {...g.bind('smtp.host')} placeholder="smtp.hostinger.com" />
                  )}
                </Field>
                <Field label="Port">
                  {(a) => (
                    <Input {...a} {...g.bind('smtp.port', { type: 'number' })} type="number" />
                  )}
                </Field>
                <Field label="Username">{(a) => <Input {...a} {...g.bind('smtp.user')} />}</Field>
                <Field label="Use SSL (port 465)">
                  {() => (
                    <Switch
                      checked={Boolean(g.values.smtp?.secure)}
                      onChange={(v) => g.setPath('smtp.secure', v)}
                      label="Use SSL"
                    />
                  )}
                </Field>
                <div className="sm:col-span-2">
                  <SecretField
                    secretKey="email.smtp.password"
                    label="SMTP password"
                    status={secrets['email.smtp.password']}
                  />
                </div>
              </>
            )}
            {d === 'resend' && (
              <>
                <Field label="API base URL" className="sm:col-span-2">
                  {(a) => <Input {...a} {...g.bind('resend.baseUrl')} />}
                </Field>
                <div className="sm:col-span-2">
                  <SecretField
                    secretKey="email.resend.apiKey"
                    label="Resend API key"
                    status={secrets['email.resend.apiKey']}
                  />
                </div>
              </>
            )}
            {d === 'brevo' && (
              <>
                <Field label="API base URL" className="sm:col-span-2">
                  {(a) => <Input {...a} {...g.bind('brevo.baseUrl')} />}
                </Field>
                <div className="sm:col-span-2">
                  <SecretField
                    secretKey="email.brevo.apiKey"
                    label="Brevo API key"
                    status={secrets['email.brevo.apiKey']}
                  />
                </div>
              </>
            )}
            {d === 'ses' && (
              <>
                <Field label="Region">
                  {(a) => <Input {...a} {...g.bind('ses.region')} placeholder="eu-west-1" />}
                </Field>
                <Field label="Access key ID">
                  {(a) => <Input {...a} {...g.bind('ses.accessKeyId')} />}
                </Field>
                <div className="sm:col-span-2">
                  <SecretField
                    secretKey="email.ses.secretAccessKey"
                    label="Secret access key"
                    status={secrets['email.ses.secretAccessKey']}
                  />
                </div>
              </>
            )}
            {d === 'mailgun' && (
              <>
                <Field label="API base URL">
                  {(a) => <Input {...a} {...g.bind('mailgun.baseUrl')} />}
                </Field>
                <Field label="Sending domain">
                  {(a) => (
                    <Input {...a} {...g.bind('mailgun.domain')} placeholder="mg.yourdomain.com" />
                  )}
                </Field>
                <div className="sm:col-span-2">
                  <SecretField
                    secretKey="email.mailgun.apiKey"
                    label="Mailgun API key"
                    status={secrets['email.mailgun.apiKey']}
                  />
                </div>
              </>
            )}
            {d === 'postmark' && (
              <>
                <Field label="API base URL">
                  {(a) => <Input {...a} {...g.bind('postmark.baseUrl')} />}
                </Field>
                <Field label="Message stream">
                  {(a) => <Input {...a} {...g.bind('postmark.messageStream')} />}
                </Field>
                <div className="sm:col-span-2">
                  <SecretField
                    secretKey="email.postmark.serverToken"
                    label="Server API token"
                    status={secrets['email.postmark.serverToken']}
                  />
                </div>
              </>
            )}
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={g.saving}>
              Save email settings
            </Button>
          </CardFooter>
        </form>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Test connection</CardTitle>
          <CardDescription>
            Checks the credentials with the provider, then sends a sample email. Save your settings
            first.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={to}
              onChange={(e) => setTo(e.target.value)}
              type="email"
              placeholder="you@example.com"
              aria-label="Send test to"
            />
            <Button onClick={test} loading={testing} disabled={!to}>
              Send test email
            </Button>
          </div>
          <TestResult result={result} />
        </CardContent>
      </Card>
      <InboxCheck />
      <BounceEvents />
    </div>
  );
}

/** Bounces and spam reports for campaign emails sent from the platform address (D-215). */
function BounceEvents() {
  const q = useQuery({
    queryKey: ['/admin/settings/email/events-url'],
    queryFn: () => api.get('/admin/settings/email/events-url'),
  });
  const d = q.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Bounces and spam reports</CardTitle>
        <CardDescription>
          Businesses without their own email domain send campaigns from your address. Add this URL
          as a webhook in your email service (Resend, Mailgun, Postmark, Brevo, or an Amazon SNS
          topic for SES) for delivered, bounced and spam-complaint events. Bounced addresses then
          stop getting emails, and campaigns with bad lists pause by themselves.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isError && <Alert variant="danger">{q.error.message}</Alert>}
        {d && (
          <>
            <Input readOnly value={d.url} aria-label="Events webhook URL" className="font-mono" />
            <p className="text-sm text-muted-foreground">
              Last 30 days: {d.last30.sent.toLocaleString('en')} campaign emails,{' '}
              {d.last30.bounced.toLocaleString('en')} bounced,{' '}
              {d.last30.complained.toLocaleString('en')} spam reports.
              {d.last30.sent > 50 && !d.last30.reported
                ? ' No events have arrived yet: check the webhook is set up.'
                : ''}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const CHECK_TONE = { ok: 'success', warn: 'warning', bad: 'danger' };
const CHECK_WORD = { ok: 'OK', warn: 'Check', bad: 'Fix' };

/** SPF / DKIM / DMARC of the From domain: why confirmation emails land in spam (or nowhere). */
function InboxCheck() {
  const q = useQuery({
    queryKey: ['/admin/settings/email/deliverability'],
    queryFn: () => api.get('/admin/settings/email/deliverability'),
    enabled: false,
  });
  const r = q.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Inbox check</CardTitle>
        <CardDescription>
          Gmail, Yahoo and Outlook put email in spam, or drop it, when the From domain isn’t
          authenticated. This checks the DNS of your From address’s domain. Save your settings
          first.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Button onClick={() => q.refetch()} loading={q.isFetching} variant="outline">
          {r ? 'Check again' : 'Check my sending domain'}
        </Button>
        {q.isError && <Alert variant="danger">{q.error.message}</Alert>}
        {r && (
          <>
            <Alert variant={r.ok ? 'success' : 'warning'}>
              {r.ok
                ? `${r.domain} is set up for inbox delivery.`
                : `Fix the items below for ${r.domain || 'your From address'}, then check again. DNS changes can take up to an hour to show.`}
            </Alert>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {r.checks.map((c) => (
                <li key={c.key} className="flex gap-3 p-3 text-sm">
                  <Badge variant={CHECK_TONE[c.status]} className="h-fit shrink-0">
                    {CHECK_WORD[c.status]}
                  </Badge>
                  <div className="min-w-0">
                    <p className="font-medium">{c.label}</p>
                    <p className="break-words text-muted-foreground">{c.detail}</p>
                    {c.fix && <p className="mt-1 break-words">{c.fix}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function StorageTab({ settings, secrets }) {
  const g = useGroup('storage', settings.storage);
  const [result, setResult] = useState(null);
  const [testing, setTesting] = useState(false);
  const test = async () => {
    setTesting(true);
    try {
      setResult(await api.post('/admin/settings/storage/test'));
    } finally {
      setTesting(false);
    }
  };
  return (
    <Card>
      <form onSubmit={g.save}>
        <CardHeader>
          <CardTitle>File storage</CardTitle>
          <CardDescription>
            Uploads (documents, images, recordings). Local disk works on hPanel; S3/R2 scales
            better.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <Field label="Driver" className="sm:col-span-2">
            {(a) => (
              <Select {...a} {...g.bind('driver')}>
                <option value="local">Local disk (storage/ folder)</option>
                <option value="s3">S3-compatible (AWS S3, Cloudflare R2)</option>
              </Select>
            )}
          </Field>
          {g.values.driver === 's3' && (
            <>
              <Field
                label="Endpoint"
                hint="R2: https://<account>.r2.cloudflarestorage.com"
                className="sm:col-span-2"
                error={g.errors['s3.endpoint']}
              >
                {(a) => <Input {...a} {...g.bind('s3.endpoint')} />}
              </Field>
              <Field label="Bucket">{(a) => <Input {...a} {...g.bind('s3.bucket')} />}</Field>
              <Field label="Region">{(a) => <Input {...a} {...g.bind('s3.region')} />}</Field>
              <Field label="Access key ID" className="sm:col-span-2">
                {(a) => <Input {...a} {...g.bind('s3.accessKeyId')} />}
              </Field>
              <div className="sm:col-span-2">
                <SecretField
                  secretKey="storage.s3.secretAccessKey"
                  label="Secret access key"
                  status={secrets['storage.s3.secretAccessKey']}
                />
              </div>
            </>
          )}
          <Field label="Signed link lifetime (seconds)">
            {(a) => (
              <Input {...a} {...g.bind('signedUrlTtlSeconds', { type: 'number' })} type="number" />
            )}
          </Field>
          <div className="sm:col-span-2">
            <TestResult result={result} />
          </div>
        </CardContent>
        <CardFooter>
          <Button variant="outline" onClick={test} loading={testing}>
            Test connection
          </Button>
          <Button type="submit" loading={g.saving}>
            Save storage settings
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/** Comma-separated whole numbers, kept as typed until the field loses focus. */
function DaysInput({ value, onChange, ...rest }) {
  const [text, setText] = useState(null);
  const parse = (t) =>
    t
      .split(/[,\s]+/)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 10);
  return (
    <Input
      {...rest}
      value={text ?? value.join(', ')}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parse(e.target.value));
      }}
      onBlur={() => setText(null)}
      placeholder="2, 7, 14, 21, 27"
    />
  );
}

function SecurityTab({ settings }) {
  const g = useGroup('security', settings.security);
  return (
    <Card>
      <form onSubmit={g.save}>
        <CardHeader>
          <CardTitle>Security</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {[
            [
              'requireAdmin2fa',
              'Require two-factor authentication for platform staff',
              'Strongly recommended. Staff without 2FA can’t open the admin panel.',
            ],
            ['allowRegistration', 'Allow new sign-ups', 'Turn off to run invite-only.'],
          ].map(([k, label, hint]) => (
            <div key={k} className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium">{label}</p>
                <p className="text-sm text-muted-foreground">{hint}</p>
              </div>
              <Switch
                checked={Boolean(g.values[k])}
                onChange={(v) => g.setPath(k, v)}
                label={label}
              />
            </div>
          ))}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Minimum password length" error={g.errors.passwordMinLength}>
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('passwordMinLength', { type: 'number' })}
                  type="number"
                  min={8}
                />
              )}
            </Field>
            <Field label="Session length (days)" error={g.errors.sessionDays}>
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('sessionDays', { type: 'number' })}
                  type="number"
                  min={1}
                />
              )}
            </Field>
          </div>
          <div className="space-y-4 border-t border-border pt-5">
            <div>
              <p className="font-medium">Sign-up protection</p>
              <p className="text-sm text-muted-foreground">
                Keeps fake and fraud accounts out. Use <b>Block fraud</b> on a user to add them here
                automatically.
              </p>
            </div>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium">Refuse temporary email addresses</p>
                <p className="text-sm text-muted-foreground">
                  Mailinator, 10minutemail, yopmail and other throwaway inboxes.
                </p>
              </div>
              <Switch
                checked={g.values.signup?.blockDisposable !== false}
                onChange={(v) => g.setPath('signup.blockDisposable', v)}
                label="Refuse temporary email addresses"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Sign-ups per network per day" hint="0 = no limit">
                {(a) => (
                  <Input
                    {...a}
                    {...g.bind('signup.perIpPerDay', { type: 'number' })}
                    type="number"
                    min={0}
                  />
                )}
              </Field>
              <Field
                label="Hours to confirm email"
                hint="Then changes pause until confirmed. 0 = off"
              >
                {(a) => (
                  <Input
                    {...a}
                    {...g.bind('signup.verifyWithinHours', { type: 'number' })}
                    type="number"
                    min={0}
                  />
                )}
              </Field>
              <Field
                label="Delete unconfirmed after (days)"
                hint="Only accounts that built nothing. 0 = never"
              >
                {(a) => (
                  <Input
                    {...a}
                    {...g.bind('signup.purgeUnverifiedDays', { type: 'number' })}
                    type="number"
                    min={0}
                  />
                )}
              </Field>
            </div>
            <Field
              label="Blocklist"
              hint="One per line: an email (numbered variants are blocked too), @domain.com, a pattern like name*@gmail.com, an IP address or a phone number. Add notes after #."
            >
              {(a) => (
                <Textarea
                  {...a}
                  {...g.bind('signup.blocklist')}
                  rows={6}
                  className="font-mono text-xs"
                  placeholder={'scammer@gmail.com  # fraud report\n@spam-domain.com\n102.89.0.1'}
                />
              )}
            </Field>
          </div>
          <div className="space-y-4 border-t border-border pt-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-medium">Delete accounts that never set up</p>
                <p className="text-sm text-muted-foreground">
                  People who sign up but never set up their assistant (no training, no setup wizard,
                  no products, channels, chats or payments) get reminder emails and a dashboard
                  banner, then their account is deleted for good. Nobody is deleted within 3 days of
                  signing in or of their last reminder.
                </p>
              </div>
              <Switch
                checked={g.values.inactive?.enabled !== false}
                onChange={(v) => g.setPath('inactive.enabled', v)}
                label="Delete accounts that never set up"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Delete after (days from sign-up)" hint="0 = only send reminders">
                {(a) => (
                  <Input
                    {...a}
                    {...g.bind('inactive.deleteAfterDays', { type: 'number' })}
                    type="number"
                    min={0}
                  />
                )}
              </Field>
              <Field label="Reminder days" hint="Days after sign-up, comma separated">
                {(a) => (
                  <DaysInput
                    {...a}
                    value={g.values.inactive?.remindDays ?? []}
                    onChange={(v) => g.setPath('inactive.remindDays', v)}
                  />
                )}
              </Field>
            </div>
          </div>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function ContentTab({ settings }) {
  const g = useGroup('content', settings.content);
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (v) => ({
            imageModel: v.imageModel,
            imageQuality: v.imageQuality,
            creditsPerImage: Number(v.creditsPerImage),
            imageUsdEach: Number(v.imageUsdEach),
            allowGlobalImages: Boolean(v.allowGlobalImages),
            enhancePrompts: v.enhancePrompts !== false,
            designedText: v.designedText !== false,
            designQuality: v.designQuality || 'high',
            imageUsdHigh: Number(v.imageUsdHigh ?? 0),
          }))
        }
      >
        <CardHeader>
          <CardTitle>Image generation</CardTitle>
          <CardDescription>
            Content Studio images use OpenAI’s Images API. If OpenAI retires a model, change the
            model name here; no redeploy needed.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Image model" hint="For example gpt-image-2" error={g.errors.imageModel}>
              {(a) => <Input {...a} {...g.bind('imageModel')} />}
            </Field>
            <Field label="Quality" error={g.errors.imageQuality}>
              {(a) => (
                <Select {...a} {...g.bind('imageQuality')}>
                  {['medium', 'high', 'xhigh', 'max', 'auto', 'low'].map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Credits per image" error={g.errors.creditsPerImage}>
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('creditsPerImage', { type: 'number' })}
                  type="number"
                  min={1}
                />
              )}
            </Field>
            <Field
              label="Your cost per image (USD)"
              hint="Used for usage reports"
              error={g.errors.imageUsdEach}
            >
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('imageUsdEach', { type: 'number' })}
                  type="number"
                  min={0}
                  step="0.001"
                />
              )}
            </Field>
            <Field
              label="Quality for flyers, ads and statuses"
              hint="Small text on flyers needs high"
              error={g.errors.designQuality}
            >
              {(a) => (
                <Select {...a} {...g.bind('designQuality')}>
                  {['high', 'medium', 'xhigh', 'max', 'auto', 'low'].map((q) => (
                    <option key={q} value={q}>
                      {q}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field
              label="Your cost per high-quality image (USD)"
              hint="Used for usage reports"
              error={g.errors.imageUsdHigh}
            >
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('imageUsdHigh', { type: 'number' })}
                  type="number"
                  min={0}
                  step="0.001"
                />
              )}
            </Field>
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Let businesses use your OpenAI key for images</p>
              <p className="text-sm text-muted-foreground">
                Counts against each business’s image credits.
              </p>
            </div>
            <Switch
              checked={Boolean(g.values.allowGlobalImages)}
              onChange={(v) => g.setPath('allowGlobalImages', v)}
              label="Let businesses use your OpenAI key for images"
            />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Turn short prompts into a full design brief</p>
              <p className="text-sm text-muted-foreground">
                Before each image, the AI writes a detailed art-directed brief from what the user
                typed (one small chat request), so short prompts still give magazine-quality
                results.
              </p>
            </div>
            <Switch
              checked={g.values.enhancePrompts !== false}
              onChange={(v) => g.setPath('enhancePrompts', v)}
              label="Turn short prompts into a full design brief"
            />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-medium">Let the AI typeset flyers, ads and statuses</p>
              <p className="text-sm text-muted-foreground">
                The image model lays out the headline, services, offer, call to action and contact
                bar like a professional flyer. Off: the image has no text and the headline is added
                on top.
              </p>
            </div>
            <Switch
              checked={g.values.designedText !== false}
              onChange={(v) => g.setPath('designedText', v)}
              label="Let the AI typeset flyers, ads and statuses"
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
  );
}

/** Platform-key trial (D-084): how long non-paying businesses may use the platform's AI keys. */
function PlatformKeysTab({ settings }) {
  const initial = useMemo(
    () => ({
      trial: {
        enabled: false,
        days: 7,
        noticeDaysBefore: 2,
        ...(settings.platformKeys?.trial ?? {}),
      },
    }),
    [settings.platformKeys],
  );
  const g = useGroup('platformKeys', initial);
  const t = g.values.trial ?? initial.trial;
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (v) => ({
            trial: {
              enabled: Boolean(v.trial.enabled),
              days: Number(v.trial.days),
              noticeDaysBefore: Number(v.trial.noticeDaysBefore),
            },
          }))
        }
      >
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Free trial of the platform keys {t.enabled && <Badge variant="success">On</Badge>}
          </CardTitle>
          <CardDescription>
            Businesses that don’t pay for a plan can use the platform’s AI keys (AI replies,
            knowledge base, Content Studio images and AI calls) for a limited time. After that they
            add their own OpenAI or Anthropic key, or choose a paid plan. Paid plans keep the
            platform keys as set under AI → plan rules. Businesses can always use their own keys.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">Limit the platform keys to a trial</span>
            <Switch
              checked={Boolean(t.enabled)}
              onChange={(v) => g.setPath('trial.enabled', v)}
              label="Limit the platform keys to a trial"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Trial length (days)"
              error={g.errors['trial.days']}
              hint="Counted from sign-up, or from when you turn this on for businesses that already exist. Changing it moves everyone’s end date (except businesses you set a date for)."
            >
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  min={1}
                  max={365}
                  {...g.bind('trial.days', { type: 'number' })}
                />
              )}
            </Field>
            <Field
              label="Warn this many days before the end"
              error={g.errors['trial.noticeDaysBefore']}
              hint="Owners get an in-app notice and an email, plus WhatsApp/SMS when billing alerts are set up and their phone is verified. Another notice goes out when it ends."
            >
              {(a) => (
                <Input
                  {...a}
                  type="number"
                  min={0}
                  max={30}
                  {...g.bind('trial.noticeDaysBefore', { type: 'number' })}
                />
              )}
            </Field>
          </div>
          {t.startedAt && (
            <p className="text-sm text-muted-foreground">
              Turned on {new Date(t.startedAt).toLocaleDateString()}. Extend or end it for one
              business in Admin → Workspaces.
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Notices tell people to contact you using the support email and WhatsApp in Branding.
          </p>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

const SITE_CHAT_DEFAULT = { mode: 'off', botId: '', script: '', domains: [] };

/** Chat bubble on the platform's own public pages: one of our bots or a pasted chat script. */
function SiteChatCard({ settings }) {
  const initial = useMemo(
    () => ({ siteChat: { ...SITE_CHAT_DEFAULT, ...(settings.marketing?.siteChat ?? {}) } }),
    [settings.marketing],
  );
  const g = useGroup('marketing', initial);
  const sc = g.values.siteChat ?? SITE_CHAT_DEFAULT;
  const [q, setQ] = useState('');
  const bots = useQuery({
    queryKey: ['admin-bots', q],
    queryFn: () => api.get(`/admin/bots${q ? `?q=${encodeURIComponent(q)}` : ''}`),
    enabled: sc.mode === 'bot',
  });
  const [domains, setDomains] = useState((sc.domains ?? []).join('\n'));
  useEffect(() => {
    setDomains((initial.siteChat.domains ?? []).join('\n'));
  }, [initial]);
  const list = bots.data?.bots ?? [];
  const chosen = list.some((b) => b.id === sc.botId);
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (v) => ({
            siteChat: {
              ...v.siteChat,
              domains: domains
                .split(/[\s,]+/)
                .map((d) => d.trim())
                .filter(Boolean),
            },
          }))
        }
      >
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Site chat {sc.mode !== 'off' && <Badge variant="success">On</Badge>}
          </CardTitle>
          <CardDescription>
            A chat bubble on your public website (home, pricing, features, contact…). Business pages
            like shops, checkouts and bookings never show it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Chat on the website">
            {(a) => (
              <Select
                {...a}
                value={sc.mode}
                onChange={(e) => g.setPath('siteChat.mode', e.target.value)}
              >
                <option value="off">Off</option>
                <option value="bot">One of our own bots</option>
                <option value="script">Paste a chat script (Tawk.to, Crisp, Tidio…)</option>
              </Select>
            )}
          </Field>
          {sc.mode === 'bot' && (
            <>
              <Field label="Find a bot" hint="Search by bot or workspace name." optional>
                {(a) => <Input {...a} value={q} onChange={(e) => setQ(e.target.value)} />}
              </Field>
              <Field
                label="Bot"
                error={g.errors['siteChat.botId']}
                hint="Tip: create a workspace for your own company, train a bot on your pricing and FAQs, then pick it here. If the bot limits which websites it runs on, add this domain in its widget settings."
              >
                {(a) => (
                  <Select
                    {...a}
                    value={sc.botId}
                    onChange={(e) => g.setPath('siteChat.botId', e.target.value)}
                  >
                    <option value="">Choose a bot…</option>
                    {sc.botId && !chosen && (
                      <option value={sc.botId}>Current bot ({sc.botId})</option>
                    )}
                    {list.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} · {b.workspace}
                        {b.status === 'paused' ? ' (paused)' : ''}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </>
          )}
          {sc.mode === 'script' && (
            <>
              <Alert variant="warning">
                Code pasted here runs on every public page. Only paste the embed code your chat
                provider gives you.
              </Alert>
              <Field label="Chat script" error={g.errors['siteChat.script']}>
                {(a) => (
                  <Textarea
                    {...a}
                    rows={8}
                    className="font-mono text-xs"
                    placeholder={'<script src="https://…"></script>'}
                    value={sc.script}
                    onChange={(e) => g.setPath('siteChat.script', e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Extra domains the chat uses"
                optional
                hint="Websites named in the script are allowed automatically. If the chat doesn't appear, check the browser console for blocked addresses and add their host names here, one per line (e.g. *.tawk.to)."
                error={
                  Object.entries(g.errors).find(([k]) => k.startsWith('siteChat.domains'))?.[1]
                }
              >
                {(a) => (
                  <Textarea
                    {...a}
                    rows={3}
                    className="font-mono text-xs"
                    value={domains}
                    onChange={(e) => setDomains(e.target.value)}
                  />
                )}
              </Field>
            </>
          )}
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

const VOICE_DEFAULT = { enabled: true, autoplay: true, text: '', lang: 'en-US', rate: 1 };

/** Spoken introduction on the homepage (browser text-to-speech: free, nothing to install). */
function VoiceIntroCard({ settings }) {
  const initial = useMemo(
    () => ({ voiceIntro: { ...VOICE_DEFAULT, ...(settings.marketing?.voiceIntro ?? {}) } }),
    [settings.marketing],
  );
  const g = useGroup('marketing', initial);
  const v = g.values.voiceIntro ?? VOICE_DEFAULT;
  const preview = () => {
    if (!('speechSynthesis' in window)) return toast.error('This browser can’t speak.');
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(
      v.text || 'Hello! This is how the spoken introduction sounds on your homepage.',
    );
    u.lang = v.lang || 'en-US';
    u.rate = Number(v.rate) || 1;
    window.speechSynthesis.speak(u);
  };
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (x) => ({ voiceIntro: { ...x.voiceIntro, rate: Number(x.voiceIntro.rate) } }))
        }
      >
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Spoken introduction {v.enabled && <Badge variant="success">On</Badge>}
          </CardTitle>
          <CardDescription>
            The homepage introduces the platform out loud using the visitor’s own browser voice
            (free, no API key). Browsers only allow sound after the first tap or click, so the talk
            starts then, and a “Listen” button is always there. Visitors can switch it off for
            themselves.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">Show the spoken introduction</span>
            <Switch
              checked={Boolean(v.enabled)}
              onChange={(x) => g.setPath('voiceIntro.enabled', x)}
              label="Spoken introduction"
            />
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">Start talking by itself</span>
            <Switch
              checked={Boolean(v.autoplay)}
              onChange={(x) => g.setPath('voiceIntro.autoplay', x)}
              label="Autoplay"
              disabled={!v.enabled}
            />
          </div>
          <Field
            label="What it says"
            optional
            hint="Leave empty to use an introduction built from your brand name and homepage text."
            error={g.errors['voiceIntro.text']}
          >
            {(a) => <Textarea {...a} rows={4} {...g.bind('voiceIntro.text')} maxLength={1500} />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Voice language" error={g.errors['voiceIntro.lang']}>
              {(a) => (
                <Select {...a} {...g.bind('voiceIntro.lang')}>
                  <option value="en-US">English (US)</option>
                  <option value="en-GB">English (UK)</option>
                  <option value="en-NG">English (Nigeria)</option>
                  <option value="fr-FR">French</option>
                  <option value="es-ES">Spanish</option>
                  <option value="pt-BR">Portuguese</option>
                  <option value="ar-SA">Arabic</option>
                </Select>
              )}
            </Field>
            <Field label={`Speed (${Number(v.rate).toFixed(1)}×)`}>
              {(a) => (
                <input
                  id={a.id}
                  type="range"
                  min="0.6"
                  max="1.4"
                  step="0.1"
                  className="w-full"
                  value={v.rate}
                  onChange={(e) => g.setPath('voiceIntro.rate', Number(e.target.value))}
                />
              )}
            </Field>
          </div>
        </CardContent>
        <CardFooter className="flex gap-2">
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
          <Button type="button" variant="outline" onClick={preview}>
            Preview voice
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

function MaintenanceTab({ settings }) {
  const g = useGroup('maintenance', settings.maintenance);
  const m = useGroup('marketing', settings.marketing);
  return (
    <div className="space-y-6">
      <Card>
        <form onSubmit={g.save}>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Maintenance mode {g.values.enabled && <Badge variant="danger">On</Badge>}
            </CardTitle>
            <CardDescription>
              Pauses the workspace dashboard for everyone except platform staff. Sign-in and the
              admin panel keep working.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm font-medium">Enable maintenance mode</span>
              <Switch
                checked={Boolean(g.values.enabled)}
                onChange={(v) => g.setPath('enabled', v)}
                label="Maintenance mode"
              />
            </div>
            <Field label="Message shown to users">
              {(a) => <Textarea {...a} {...g.bind('message')} rows={2} />}
            </Field>
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={g.saving}>
              Save
            </Button>
          </CardFooter>
        </form>
      </Card>
      <Card>
        <form onSubmit={m.save}>
          <CardHeader>
            <CardTitle>Marketing site</CardTitle>
            <CardDescription>Homepage hero and the announcement bar.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Hero title" error={m.errors.heroTitle}>
              {(a) => <Input {...a} {...m.bind('heroTitle')} />}
            </Field>
            <Field label="Hero subtitle" error={m.errors.heroSubtitle}>
              {(a) => <Textarea {...a} {...m.bind('heroSubtitle')} rows={2} />}
            </Field>
            <Field label="Announcement bar" hint="Leave empty to hide" optional>
              {(a) => <Input {...a} {...m.bind('announcement')} />}
            </Field>
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={m.saving}>
              Save
            </Button>
          </CardFooter>
        </form>
      </Card>
      <VoiceIntroCard settings={settings} />
      <SiteChatCard settings={settings} />
    </div>
  );
}

/** Website Toolkit (Phase 9): crawler limits and the Google keys for PageSpeed and Safe Browsing. */
function ToolkitTab({ settings, secrets }) {
  const g = useGroup('toolkit', settings.toolkit);
  const num = (v) => Number(v);
  return (
    <Card>
      <form
        onSubmit={(e) =>
          g.save(e, (v) => ({
            userAgent: v.userAgent,
            maxSites: num(v.maxSites),
            crawl: {
              maxPages: num(v.crawl.maxPages),
              linkChecks: num(v.crawl.linkChecks),
              delayMs: num(v.crawl.delayMs),
            },
            manualGapMinutes: {
              seo: num(v.manualGapMinutes.seo),
              security: num(v.manualGapMinutes.security),
            },
            psi: {
              enabled: Boolean(v.psi.enabled),
              apiBase: v.psi.apiBase,
              strategy: v.psi.strategy,
            },
            safeBrowsing: {
              enabled: Boolean(v.safeBrowsing.enabled),
              apiBase: v.safeBrowsing.apiBase,
            },
            rdapBase: v.rdapBase,
            latestWordPress: v.latestWordPress ?? '',
            retrySeconds: num(v.retrySeconds),
            visibility: {
              enabled: v.visibility?.enabled !== false,
              questions: num(v.visibility?.questions ?? 3),
              monthlyChecks: num(v.visibility?.monthlyChecks ?? 4),
            },
          }))
        }
      >
        <CardHeader>
          <CardTitle>Website Toolkit</CardTitle>
          <CardDescription>
            SEO audits, uptime monitors and passive security scans. Without Google keys, speed
            scores and blacklist checks use sample data (Demo Mode) or are skipped.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Crawler user agent" className="sm:col-span-2" error={g.errors.userAgent}>
              {(a) => <Input {...a} {...g.bind('userAgent')} />}
            </Field>
            <Field label="Websites per business" error={g.errors.maxSites}>
              {(a) => (
                <Input {...a} {...g.bind('maxSites', { type: 'number' })} type="number" min={1} />
              )}
            </Field>
            <Field label="Pages per SEO audit" error={g.errors['crawl.maxPages']}>
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('crawl.maxPages', { type: 'number' })}
                  type="number"
                  min={1}
                />
              )}
            </Field>
            <Field label="Links checked per audit" error={g.errors['crawl.linkChecks']}>
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('crawl.linkChecks', { type: 'number' })}
                  type="number"
                  min={0}
                />
              )}
            </Field>
            <Field label="Pause between pages (ms)" hint="Be gentle with customers’ servers">
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('crawl.delayMs', { type: 'number' })}
                  type="number"
                  min={0}
                />
              )}
            </Field>
            <Field label="Minutes between manual SEO audits">
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('manualGapMinutes.seo', { type: 'number' })}
                  type="number"
                  min={0}
                />
              )}
            </Field>
            <Field label="Minutes between manual security scans">
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('manualGapMinutes.security', { type: 'number' })}
                  type="number"
                  min={0}
                />
              )}
            </Field>
            <Field
              label="AI visibility: questions per check"
              hint="Each question is one short AI answer, metered to the business"
              error={g.errors['visibility.questions']}
            >
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('visibility.questions', { type: 'number' })}
                  type="number"
                  min={1}
                  max={5}
                />
              )}
            </Field>
            <Field
              label="AI visibility: checks per business every 30 days"
              hint="0 turns the check off"
              error={g.errors['visibility.monthlyChecks']}
            >
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('visibility.monthlyChecks', { type: 'number' })}
                  type="number"
                  min={0}
                />
              )}
            </Field>
            <Field label="Seconds between confirmation re-checks" error={g.errors.retrySeconds}>
              {(a) => (
                <Input
                  {...a}
                  {...g.bind('retrySeconds', { type: 'number' })}
                  type="number"
                  min={10}
                />
              )}
            </Field>
            <Field
              label="Latest WordPress version"
              optional
              hint="Only used if the WordPress API can’t be reached"
            >
              {(a) => <Input {...a} {...g.bind('latestWordPress')} placeholder="6.8.1" />}
            </Field>
          </div>
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">PageSpeed Insights</p>
                <p className="text-sm text-muted-foreground">Core Web Vitals in SEO audits.</p>
              </div>
              <Switch
                checked={Boolean(g.values.psi?.enabled)}
                onChange={(v) => g.setPath('psi.enabled', v)}
                label="PageSpeed Insights"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="API endpoint" className="sm:col-span-2">
                {(a) => <Input {...a} {...g.bind('psi.apiBase')} />}
              </Field>
              <Field label="Strategy">
                {(a) => (
                  <Select {...a} {...g.bind('psi.strategy')}>
                    <option value="mobile">mobile</option>
                    <option value="desktop">desktop</option>
                  </Select>
                )}
              </Field>
              <SecretField
                secretKey="toolkit.psi.apiKey"
                label="Google API key"
                status={secrets['toolkit.psi.apiKey']}
              />
            </div>
          </div>
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-medium">Google Safe Browsing</p>
                <p className="text-sm text-muted-foreground">
                  Malware and phishing blacklist check in security scans.
                </p>
              </div>
              <Switch
                checked={Boolean(g.values.safeBrowsing?.enabled)}
                onChange={(v) => g.setPath('safeBrowsing.enabled', v)}
                label="Google Safe Browsing"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="API endpoint" className="sm:col-span-2">
                {(a) => <Input {...a} {...g.bind('safeBrowsing.apiBase')} />}
              </Field>
              <SecretField
                secretKey="toolkit.safeBrowsing.apiKey"
                label="Google API key"
                status={secrets['toolkit.safeBrowsing.apiKey']}
              />
            </div>
          </div>
          <Field label="RDAP lookup base" hint="Domain expiry dates" error={g.errors.rdapBase}>
            {(a) => <Input {...a} {...g.bind('rdapBase')} />}
          </Field>
        </CardContent>
        <CardFooter>
          <Button type="submit" loading={g.saving}>
            Save
          </Button>
        </CardFooter>
      </form>
    </Card>
  );
}

/** HubSpot app credentials for two-way contact sync (D-125). */
function IntegrationsTab({ settings, secrets }) {
  const initial = useMemo(() => settings.integrations ?? {}, [settings.integrations]);
  const g = useGroup('integrations', initial);
  const hs = g.values.hubspot ?? {};
  const redirect = `${location.origin}/oauth/hubspot`;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <form
          onSubmit={(e) =>
            g.save(e, (v) => ({
              ...v,
              hubspot: {
                clientId: String(v.hubspot?.clientId ?? '').trim(),
                authBase: v.hubspot?.authBase,
                apiBase: v.hubspot?.apiBase,
                apiVersion: v.hubspot?.apiVersion,
                syncEvery: Number(v.hubspot?.syncEvery),
              },
            }))
          }
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              HubSpot{' '}
              {hs.clientId && secrets['integrations.hubspot.clientSecret']?.set ? (
                <Badge variant="success">Ready</Badge>
              ) : (
                <Badge>Not set up</Badge>
              )}
            </CardTitle>
            <CardDescription>
              Businesses connect their HubSpot account in one click and their contacts sync both
              ways. Until this is set up they can only try the demo connection.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <Field label="Client ID" error={g.errors['hubspot.clientId']}>
              {(a) => <Input {...a} {...g.bind('hubspot.clientId')} autoComplete="off" />}
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="API version"
                error={g.errors['hubspot.apiVersion']}
                hint="HubSpot’s dated API version, like 2026-09."
              >
                {(a) => <Input {...a} {...g.bind('hubspot.apiVersion')} />}
              </Field>
              <Field
                label="Sync every (minutes)"
                error={g.errors['hubspot.syncEvery']}
                hint="5 to 1440."
              >
                {(a) => (
                  <Input
                    {...a}
                    type="number"
                    min={5}
                    max={1440}
                    {...g.bind('hubspot.syncEvery', { type: 'number' })}
                  />
                )}
              </Field>
            </div>
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={g.saving}>
              Save
            </Button>
          </CardFooter>
        </form>
      </Card>
      <div className="min-w-0 space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>HubSpot secret</CardTitle>
          </CardHeader>
          <CardContent>
            <SecretField
              secretKey="integrations.hubspot.clientSecret"
              label="Client secret"
              status={secrets['integrations.hubspot.clientSecret']}
              hint="From your HubSpot app’s Auth page."
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>How to set it up</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              <li>
                In a HubSpot developer account, create an app that uses OAuth (a public app, so any
                business can install it).
              </li>
              <li>
                Add this redirect URL: <code className="break-all">{redirect}</code>
              </li>
              <li>
                Add the scopes <code>oauth</code>, <code>crm.objects.contacts.read</code> and{' '}
                <code>crm.objects.contacts.write</code>.
              </li>
              <li>Paste the client ID here and the client secret on the right, then save.</li>
            </ol>
          </CardContent>
        </Card>
      </div>
      <Card className="min-w-0 lg:col-span-2">
        <form
          onSubmit={(e) =>
            g.save(e, (v) => ({
              ...v,
              google: {
                ...v.google,
                clientId: String(v.google?.clientId ?? '').trim(),
                calendarEnabled: v.google?.calendarEnabled !== false,
                testers: (Array.isArray(v.google?.testers)
                  ? v.google.testers
                  : String(v.google?.testers ?? '').split(/[\s,;]+/)
                )
                  .map((e) => String(e).trim())
                  .filter(Boolean),
              },
              googleBusiness: {
                ...v.googleBusiness,
                syncEvery: Number(v.googleBusiness?.syncEvery),
              },
              googlePlaces: {
                ...v.googlePlaces,
                syncHours: Number(v.googlePlaces?.syncHours ?? 24),
              },
            }))
          }
        >
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              Google (Calendar and Business Profile){' '}
              {g.values.google?.clientId && secrets['integrations.google.clientSecret']?.set ? (
                <Badge variant="success">Ready</Badge>
              ) : (
                <Badge>Not set up</Badge>
              )}
            </CardTitle>
            <CardDescription>
              One Google web client lets staff sync their calendars and lets businesses connect
              their Google listing: reviews with AI replies, posts and opening hours.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 lg:grid-cols-2">
            <div className="min-w-0 space-y-4">
              <Field label="OAuth client ID" error={g.errors['google.clientId']}>
                {(a) => <Input {...a} {...g.bind('google.clientId')} autoComplete="off" />}
              </Field>
              <SecretField
                secretKey="integrations.google.clientSecret"
                label="OAuth client secret"
                status={secrets['integrations.google.clientSecret']}
              />
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">Google Calendar</p>
                  <p className="text-sm text-muted-foreground">
                    Show “Connect Google Calendar” to businesses. Turn off until Google verifies
                    your app: other people would only see Google’s “access blocked” page.
                  </p>
                </div>
                <Switch
                  checked={g.values.google?.calendarEnabled !== false}
                  onChange={(v) => g.setPath('google.calendarEnabled', v)}
                  label="Google Calendar"
                />
              </div>
              <Field
                label="Testers who still see the Google buttons"
                hint="Sign-in emails of accounts here (also add them as Google test users), one per line. Used while Calendar or Business Profile is switched off, e.g. to record Google’s verification video."
                error={g.errors['google.testers']}
              >
                {(a) => (
                  <Textarea
                    {...a}
                    rows={2}
                    value={
                      Array.isArray(g.values.google?.testers)
                        ? g.values.google.testers.join('\n')
                        : (g.values.google?.testers ?? '')
                    }
                    onChange={(e) => g.setPath('google.testers', e.target.value)}
                  />
                )}
              </Field>
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">Google Business Profile</p>
                  <p className="text-sm text-muted-foreground">
                    Let businesses connect their Google listing. Turn off until Google approves your
                    API access and verifies the app; testers below still see it.
                  </p>
                </div>
                <Switch
                  checked={Boolean(g.values.googleBusiness?.enabled)}
                  onChange={(v) => g.setPath('googleBusiness.enabled', v)}
                  label="Google Business Profile"
                />
              </div>
              <Field
                label="Check for new reviews every (minutes)"
                error={g.errors['googleBusiness.syncEvery']}
                hint="30 to 1440."
              >
                {(a) => (
                  <Input
                    {...a}
                    type="number"
                    min={30}
                    max={1440}
                    {...g.bind('googleBusiness.syncEvery', { type: 'number' })}
                  />
                )}
              </Field>
              <div className="space-y-3 rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Google reviews quick connect</p>
                    <p className="text-sm text-muted-foreground">
                      Businesses without Business Profile access find their listing and get their
                      newest reviews daily (Places API, read-only). Uses this key, or the Growth
                      Agent’s Places key.
                    </p>
                  </div>
                  <Switch
                    checked={g.values.googlePlaces?.enabled !== false}
                    onChange={(v) => g.setPath('googlePlaces.enabled', v)}
                    label="Google reviews quick connect"
                  />
                </div>
                <SecretField
                  secretKey="integrations.googlePlaces.apiKey"
                  label="Places API key"
                  status={secrets['integrations.googlePlaces.apiKey']}
                />
                <Field label="Check every (hours)" hint="Each check is one Place Details call.">
                  {(a) => (
                    <Input
                      {...a}
                      type="number"
                      min={1}
                      max={168}
                      {...g.bind('googlePlaces.syncHours', { type: 'number' })}
                    />
                  )}
                </Field>
              </div>
            </div>
            <ol className="min-w-0 list-decimal space-y-2 pl-5 text-sm">
              <li>In Google Cloud console, create an OAuth client of type “Web application”.</li>
              <li>
                Add these redirect URIs:{' '}
                <code className="break-all">{`${location.origin}/oauth/google/calendar`}</code> and{' '}
                <code className="break-all">{`${location.origin}/oauth/google/business`}</code>
              </li>
              <li>
                Enable the Google Calendar API. For Business Profile, enable “My Business Account
                Management API”, “My Business Business Information API” and “Google My Business
                API”, then request access with Google’s Business Profile API access form (Google
                approves the project; it can take a few days).
              </li>
              <li>Paste the client ID and secret here, then save.</li>
            </ol>
          </CardContent>
          <CardFooter>
            <Button type="submit" loading={g.saving}>
              Save
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}

export default function AdminSettings() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => api.get('/admin/settings'),
  });
  const [tab, setTab] = useState('branding');
  return (
    <div>
      <PageHeader
        title="Settings"
        description="Platform-wide configuration. Secrets are encrypted at rest and never shown in full."
      />
      <Tabs
        className="mb-6"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'branding', label: 'Branding' },
          { value: 'email', label: 'Email' },
          { value: 'storage', label: 'Storage' },
          { value: 'security', label: 'Security' },
          { value: 'content', label: 'Content Studio' },
          { value: 'toolkit', label: 'Website Toolkit' },
          { value: 'keys', label: 'Platform keys' },
          { value: 'integrations', label: 'Integrations' },
          { value: 'site', label: 'Maintenance & site' },
        ]}
      />
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading ? (
        <Skeleton className="h-96 rounded-xl" />
      ) : (
        <>
          {tab === 'branding' && <BrandingTab settings={data.settings} />}
          {tab === 'email' && (
            <EmailTab settings={data.settings} secrets={data.secrets} drivers={data.emailDrivers} />
          )}
          {tab === 'storage' && <StorageTab settings={data.settings} secrets={data.secrets} />}
          {tab === 'security' && <SecurityTab settings={data.settings} />}
          {tab === 'content' && <ContentTab settings={data.settings} />}
          {tab === 'toolkit' && <ToolkitTab settings={data.settings} secrets={data.secrets} />}
          {tab === 'keys' && <PlatformKeysTab settings={data.settings} />}
          {tab === 'integrations' && (
            <IntegrationsTab settings={data.settings} secrets={data.secrets} />
          )}
          {tab === 'site' && <MaintenanceTab settings={data.settings} />}
        </>
      )}
    </div>
  );
}
