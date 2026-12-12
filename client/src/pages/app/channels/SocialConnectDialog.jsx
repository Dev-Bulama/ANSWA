import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Camera, FlaskConical, MessagesSquare } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Select, Switch } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';
import { loadFacebookSdk } from './ConnectDialog';

export const COMMENT_MODES = [
  ['public', 'Reply under the comment'],
  ['private', 'Send a private message instead'],
  ['both', 'Private message + a short public reply'],
  ['off', 'Don’t reply to comments'],
];

/** Facebook Login → pick a Page → Messenger, Instagram DMs, posting and comment replies (D-124). */
export default function SocialConnectDialog({ open, onClose, options }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [pages, setPages] = useState(null);
  const [pick, setPick] = useState(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    messenger: true,
    instagram: true,
    botId: '',
    commentMode: 'public',
  });
  const bots = useQuery({
    queryKey: ['bots', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/bots`),
    enabled: open,
  });

  const close = () => {
    setPages(null);
    setPick(null);
    onClose();
  };
  const start = async (body) => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/social/connect/start`, body);
      setPages(r.pages);
      setPick(r.pages.find((p) => !p.connectedElsewhere)?.id ?? null);
      if (!r.pages.length)
        toast.error('No Facebook Pages found. Make sure you chose at least one Page in the popup.');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const login = async () => {
    const cfg = options.login;
    setBusy(true);
    try {
      const FB = await loadFacebookSdk(cfg);
      FB.login(
        (resp) => {
          const auth = resp?.authResponse;
          if (!auth?.code && !auth?.accessToken) {
            setBusy(false);
            toast.error('Facebook login wasn’t finished. Try again when you’re ready.');
            return;
          }
          start(auth.code ? { code: auth.code } : { accessToken: auth.accessToken });
        },
        cfg.configId
          ? { config_id: cfg.configId, response_type: 'code', override_default_response_type: true }
          : { scope: cfg.scopes.join(','), return_scopes: true },
      );
    } catch (err) {
      setBusy(false);
      toast.error(err.message);
    }
  };
  const connect = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/w/${workspace.id}/social/connect/page`, {
        pageId: pick,
        ...form,
        botId: form.botId || null,
      });
      toast.success(`${r.account.pageName} connected`);
      for (const n of r.notes ?? []) toast.warning(n);
      qc.invalidateQueries({ queryKey: ['social', workspace.id] });
      qc.invalidateQueries({ queryKey: ['channels', workspace.id] });
      close();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const page = pages?.find((p) => p.id === pick);
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Connect Facebook & Instagram"
      description="One login connects your Facebook Page and the Instagram account linked to it."
      footer={
        pages ? (
          <>
            <Button variant="outline" onClick={() => setPages(null)}>
              Back
            </Button>
            <Button onClick={connect} loading={busy} disabled={!pick}>
              Connect Page
            </Button>
          </>
        ) : null
      }
    >
      {!pages ? (
        <div className="space-y-4">
          <ul className="space-y-2 text-sm text-muted-foreground">
            <li className="flex gap-2">
              <MessagesSquare className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              Your AI answers Messenger and Instagram messages.
            </li>
            <li className="flex gap-2">
              <Camera className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              Post or schedule images from Content Studio, and let the AI reply to comments.
            </li>
          </ul>
          {options?.login ? (
            <Button className="w-full" onClick={login} loading={busy}>
              Continue with Facebook
            </Button>
          ) : (
            <Alert variant="info" title="Not available yet">
              Facebook & Instagram need to be set up by the platform admin first.
            </Alert>
          )}
          {options?.demo && (
            <Button
              variant="outline"
              className="w-full"
              onClick={() => start({ demo: true })}
              loading={busy && !options?.login}
            >
              <FlaskConical className="size-4" /> Try with a demo Page
            </Button>
          )}
          <p className="text-xs text-muted-foreground">
            Instagram must be a Business or Creator account linked to your Facebook Page (in Meta
            Business Suite or the Instagram app).
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-1 text-sm font-medium">Which Page?</legend>
            {pages.map((p) => (
              <label
                key={p.id}
                className={cn(
                  'flex cursor-pointer items-center gap-3 rounded-lg border p-3',
                  pick === p.id && 'border-primary bg-primary/5',
                  p.connectedElsewhere && 'cursor-not-allowed opacity-60',
                )}
              >
                <input
                  type="radio"
                  name="page"
                  className="accent-primary"
                  checked={pick === p.id}
                  disabled={p.connectedElsewhere}
                  onChange={() => setPick(p.id)}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {p.instagram
                      ? `Instagram: @${p.instagram.username ?? p.instagram.id}`
                      : 'No Instagram account linked'}
                  </span>
                </span>
                {p.connectedElsewhere && <Badge variant="secondary">In another workspace</Badge>}
              </label>
            ))}
          </fieldset>
          {page && (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm">AI replies to Messenger messages</span>
                <Switch
                  label="Messenger"
                  checked={form.messenger}
                  onChange={(v) => setForm({ ...form, messenger: v })}
                />
              </div>
              {page.instagram && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm">AI replies to Instagram DMs</span>
                  <Switch
                    label="Instagram DMs"
                    checked={form.instagram}
                    onChange={(v) => setForm({ ...form, instagram: v })}
                  />
                </div>
              )}
              <Field label="When someone comments on a post">
                {(a) => (
                  <Select
                    {...a}
                    value={form.commentMode}
                    onChange={(e) => setForm({ ...form, commentMode: e.target.value })}
                  >
                    {COMMENT_MODES.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Assistant" optional>
                {(a) => (
                  <Select
                    {...a}
                    value={form.botId}
                    onChange={(e) => setForm({ ...form, botId: e.target.value })}
                  >
                    <option value="">Your first assistant</option>
                    {(bots.data?.bots ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
