import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button, buttonVariants } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';

/**
 * "Enter your number" WhatsApp signup through the platform's Gupshup partner account (D-085).
 * Step 1: the business types its number. Step 2: Gupshup's signup opens in a new window (Facebook login
 * + number verification). Meanwhile we check every few seconds; when the number goes live we're done.
 */
export default function PartnerConnect({ test, botPicker, botId, onBack, onDone, resume }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [phone, setPhone] = useState('');
  const [businessName, setBusinessName] = useState(workspace.name ?? '');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(resume ?? null); // { channel, link }
  const [blocked, setBlocked] = useState(false);
  const [checking, setChecking] = useState(false);
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  // Poll while waiting for Gupshup to say the number is live.
  const channelId = pending?.channel?.id;
  useEffect(() => {
    if (!channelId) return undefined;
    let stop = false;
    const tick = async () => {
      try {
        const r = await api.post(`/w/${workspace.id}/channels/${channelId}/partner/check`);
        if (!stop && r.channel?.status === 'active' && !doneRef.current) {
          doneRef.current = true;
          onDoneRef.current(r.channel);
        }
      } catch {
        /* try again on the next tick */
      }
    };
    const t = setInterval(tick, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [channelId, workspace.id]);

  const openSignup = (link, win) => {
    if (win && !win.closed) {
      win.location.href = link;
      setBlocked(false);
    } else {
      const w = window.open(link, 'whatsapp-signup', 'width=560,height=780');
      setBlocked(!w);
    }
  };

  const start = async (e) => {
    e.preventDefault();
    setErrors({});
    // Open the window now (inside the click) so pop-up blockers allow it; we fill in the link next.
    const win = window.open('', 'whatsapp-signup', 'width=560,height=780');
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/channels/whatsapp/partner/start`, {
        phone: phone.trim(),
        ...(businessName.trim() ? { businessName: businessName.trim() } : {}),
        ...(botId ? { botId } : {}),
      });
      setPending(r);
      // The waiting number shows as "Pending" in Channels straight away.
      qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
      openSignup(r.link, win);
    } catch (err) {
      win?.close();
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const reopen = async () => {
    const win = window.open('', 'whatsapp-signup', 'width=560,height=780');
    try {
      const r = await api.post(`/w/${workspace.id}/channels/${channelId}/partner/link`);
      setPending((p) => ({ ...p, link: r.link }));
      openSignup(r.link, win);
    } catch (err) {
      win?.close();
      toast.error(err.message);
    }
  };

  const checkNow = async () => {
    setChecking(true);
    try {
      const r = await api.post(`/w/${workspace.id}/channels/${channelId}/partner/check`);
      if (r.channel?.status === 'active') {
        doneRef.current = true;
        onDone(r.channel);
      } else toast.message('Not finished yet. Complete the steps in the WhatsApp signup window.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setChecking(false);
    }
  };

  if (pending)
    return (
      <div className="space-y-4 text-sm" data-testid="partner-waiting">
        <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/40 p-3">
          <Loader2 className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden />
          <div className="min-w-0">
            <p className="font-medium">Finish the WhatsApp signup in the new window</p>
            <p className="text-muted-foreground">
              Log in with Facebook, choose or create your business, then verify{' '}
              <span className="font-medium text-foreground">{pending.channel.address}</span> with
              the code WhatsApp sends you. This page updates by itself when it’s done.
            </p>
          </div>
        </div>
        {test && (
          <Alert variant="info" title="Test mode">
            The platform is in test mode: the window is a stand-in for WhatsApp’s signup and nothing
            is sent to real phones.
          </Alert>
        )}
        {blocked && (
          <Alert variant="warning" title="Your browser blocked the window">
            Use the button below to open the signup.
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          {blocked ? (
            <a href={pending.link} target="_blank" rel="noreferrer" className={buttonVariants()}>
              Open WhatsApp signup <ExternalLink className="size-4" aria-hidden />
            </a>
          ) : (
            <Button variant="outline" onClick={reopen}>
              Open the signup again <ExternalLink className="size-4" aria-hidden />
            </Button>
          )}
          <Button variant="outline" onClick={checkNow} loading={checking}>
            I’ve finished: check now
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          You can close this and come back later: the number shows as “Pending” in Channels until
          the signup is done, and we connect it as soon as it is.
        </p>
      </div>
    );

  return (
    <form className="space-y-4 text-sm" noValidate onSubmit={start}>
      <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
        <li>Enter the WhatsApp number your customers will message.</li>
        <li>A WhatsApp signup window opens: log in with Facebook and verify the number by code.</li>
        <li>That’s it. No accounts or keys to set up: your assistant starts answering.</li>
      </ol>
      <Field
        label="WhatsApp number"
        hint="With country code. It can’t be in use on the WhatsApp app at the same time: use a new number or move this one."
        error={errors.phone}
      >
        {(a) => (
          <Input
            {...a}
            autoFocus
            inputMode="tel"
            autoComplete="tel"
            placeholder="+234 803 123 4567"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="Business name"
        hint="As customers should see it on WhatsApp."
        error={errors.businessName}
      >
        {(a) => (
          <Input
            {...a}
            maxLength={100}
            value={businessName}
            onChange={(e) => setBusinessName(e.target.value)}
          />
        )}
      </Field>
      {botPicker}
      {test && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="secondary">Test mode</Badge> The signup is simulated; no real WhatsApp
          account is created.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} disabled={!phone.trim()}>
          Continue
        </Button>
        <Button type="button" variant="outline" onClick={onBack}>
          Back
        </Button>
      </div>
    </form>
  );
}
