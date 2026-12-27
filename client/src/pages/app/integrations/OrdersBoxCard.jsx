// D-208: orders box. One script the business adds to its own website (wherever it adds a chat
// script) that shows the orders and customers the assistant brings in, behind an access code.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Copy, ExternalLink, Lock, ReceiptText } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Badge, Skeleton } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';
import { copyText } from '../channels/common';

const WHERE = [
  ['WordPress', 'install the free “WPCode” plugin, then Code Snippets → Header & Footer → Footer'],
  ['Wix', 'Settings → Custom code → Add custom code (Body - end)'],
  ['Shopify', 'Online Store → Themes → Edit code → theme.liquid, just before </body>'],
  ['Squarespace', 'Settings → Advanced → Code injection → Footer'],
  [
    'Other site builders',
    'look for “Custom code”, “Header/footer scripts” or “Tracking code”, the same place you added a chat widget',
  ],
  ['Google Tag Manager', 'a new “Custom HTML” tag on all pages'],
];

export default function OrdersBoxCard({ workspace }) {
  const qc = useQueryClient();
  const key = ['orders-box', workspace.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/integrations/orders-box`),
  });
  const box = q.data?.box;
  const [code, setCode] = useState('');
  const [domains, setDomains] = useState(null);
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const [confirm, setConfirm] = useState(null);

  const save = async (body, done) => {
    setBusy(true);
    setErrors({});
    try {
      const r = await api.put(`/w/${workspace.id}/integrations/orders-box`, body);
      qc.setQueryData(key, r);
      done?.();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const reset = async (newKey) => {
    const r = await api.post(`/w/${workspace.id}/integrations/orders-box/reset`, { newKey });
    qc.setQueryData(key, r);
    toast.success(
      newKey ? 'New script made. Replace the old one on your website.' : 'Signed out everywhere.',
    );
  };

  const script = box?.script
    ? always
      ? box.script.replace(' async>', ' data-show="always" async>')
      : box.script
    : '';
  const domainText = domains ?? (box?.domains ?? []).join(', ');

  return (
    <Card>
      <CardHeader className="flex-row items-start gap-4">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <ReceiptText className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <CardTitle className="flex flex-wrap items-center gap-2">
            Orders on your website
            {box?.created && (
              <Badge variant={box.enabled ? 'success' : 'secondary'}>
                {box.enabled ? 'On' : 'Off'}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            See the orders your assistant takes (airtime, data, electricity tokens, products) and
            your customers on your own website. You add one line, in the same place you’d add a chat
            widget.
          </CardDescription>
        </div>
        {box?.created && (
          <Switch
            checked={box.enabled}
            label="Orders box on or off"
            disabled={busy}
            onChange={(v) => save({ enabled: v })}
          />
        )}
      </CardHeader>
      <CardContent className="space-y-5">
        {!q.data ? (
          <Skeleton className="h-24" />
        ) : !box.allowed ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4 text-sm">
            <Lock className="size-4 text-muted-foreground" />
            <span className="min-w-0 flex-1">This is part of the paid plans.</span>
            <Link
              className={buttonVariants({ size: 'sm' })}
              to={`/app/w/${workspace.id}/billing/plans`}
            >
              See plans
            </Link>
          </div>
        ) : !box.created ? (
          <form
            className="grid gap-3 sm:max-w-md"
            onSubmit={(e) => {
              e.preventDefault();
              save({ code, enabled: true }, () => setCode(''));
            }}
          >
            <Field
              label="Choose an access code"
              hint="You type this on your website to open your orders. Visitors without it see nothing."
              error={errors.code}
            >
              <Input
                type="password"
                autoComplete="new-password"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="At least 6 characters"
              />
            </Field>
            <div>
              <Button type="submit" disabled={busy || code.length < 6}>
                Turn on
              </Button>
            </div>
          </form>
        ) : (
          <>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">1. Copy this line</h3>
              <div className="flex min-w-0 items-start gap-2">
                <pre className="min-w-0 flex-1 overflow-x-auto rounded-lg bg-muted p-3 text-xs">
                  {script}
                </pre>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => copyText(script)}
                >
                  <Copy /> Copy
                </Button>
              </div>
              <label className="flex items-start gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={always}
                  onChange={(e) => setAlways(e.target.checked)}
                />
                <span>
                  Always show the Orders button on the pages where I paste it (pick this only for
                  your admin or staff pages; the access code is still needed).
                </span>
              </label>
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">2. Paste it on your website</h3>
              <ul className="space-y-1 text-sm text-muted-foreground">
                {WHERE.map(([name, how]) => (
                  <li key={name}>
                    <span className="font-medium text-foreground">{name}:</span> {how}.
                  </li>
                ))}
              </ul>
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">3. Open your orders</h3>
              {box.seenHost && !box.seenOk ? (
                <p className="rounded-lg bg-danger/10 p-2 text-sm text-danger">
                  Blocked on {box.seenHost} {timeAgo(box.seenAt)}: it isn’t in your list of websites
                  above. Add it (or clear the list) and save.
                </p>
              ) : box.seenHost ? (
                <p className="rounded-lg bg-success/10 p-2 text-sm text-success">
                  Working: seen on {box.seenHost} {timeAgo(box.seenAt)}.
                </p>
              ) : (
                <p className="rounded-lg bg-muted p-2 text-sm text-muted-foreground">
                  Not seen on a website yet. After pasting it, open the page once (clear your site’s
                  cache if it has one).
                </p>
              )}
              <p className="text-sm text-muted-foreground">
                On an admin page (an address with /admin, /wp-admin or /dashboard) the “Orders”
                button shows by itself. On any other page, add{' '}
                <code className="rounded bg-muted px-1">#orders</code> to the end of the address
                (for example{' '}
                <code className="rounded bg-muted px-1">
                  {box.seenHost ?? 'yourwebsite.com'}/#orders
                </code>
                ), or tick “Always show” above and paste the code again. Type your access code once;
                the button then stays in your browser only, with your orders and customers in two
                tabs. Visitors never see it.
              </p>
              <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                Can’t add code to your website? Open your orders here instead:
                <a
                  className="inline-flex items-center gap-1 underline"
                  href={box.link}
                  target="_blank"
                  rel="noreferrer"
                >
                  Open orders page <ExternalLink className="size-3" />
                </a>
              </p>
              {box.lastOpenedAt && (
                <p className="text-xs text-muted-foreground">
                  Last opened {timeAgo(box.lastOpenedAt)}.
                </p>
              )}
            </section>
            <details className="rounded-lg border border-border p-3">
              <summary className="cursor-pointer text-sm font-medium">Security settings</summary>
              <div className="mt-3 grid gap-4">
                <form
                  className="grid gap-2 sm:max-w-md"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save(
                      {
                        domains: domainText
                          .split(/[\s,]+/)
                          .map((d) => d.trim())
                          .filter(Boolean),
                      },
                      () => {
                        setDomains(null);
                        toast.success('Saved');
                      },
                    );
                  }}
                >
                  <Field
                    label="Only on these websites"
                    optional
                    hint="Separate with commas, e.g. mysite.com. Leave empty to allow any website."
                    error={errors.domains}
                  >
                    <Input value={domainText} onChange={(e) => setDomains(e.target.value)} />
                  </Field>
                  <div>
                    <Button type="submit" size="sm" variant="outline" disabled={busy}>
                      Save websites
                    </Button>
                  </div>
                </form>
                <form
                  className="grid gap-2 sm:max-w-md"
                  onSubmit={(e) => {
                    e.preventDefault();
                    save({ code }, () => {
                      setCode('');
                      toast.success('Access code changed. Everyone must type the new one.');
                    });
                  }}
                >
                  <Field label="Change access code" error={errors.code}>
                    <Input
                      type="password"
                      autoComplete="new-password"
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder="New access code"
                    />
                  </Field>
                  <div>
                    <Button
                      type="submit"
                      size="sm"
                      variant="outline"
                      disabled={busy || code.length < 6}
                    >
                      Change code
                    </Button>
                  </div>
                </form>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setConfirm('signout')}>
                    Sign out all browsers
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirm('newkey')}>
                    Make a new script
                  </Button>
                </div>
              </div>
            </details>
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        destructive={confirm === 'newkey'}
        title={confirm === 'newkey' ? 'Make a new script?' : 'Sign out all browsers?'}
        description={
          confirm === 'newkey'
            ? 'The line on your website stops working. You will need to paste the new one.'
            : 'Everyone who opened the orders box must type the access code again.'
        }
        confirmLabel={confirm === 'newkey' ? 'Make new script' : 'Sign out all'}
        onConfirm={async () => {
          await reset(confirm === 'newkey');
          setConfirm(null);
        }}
      />
    </Card>
  );
}
