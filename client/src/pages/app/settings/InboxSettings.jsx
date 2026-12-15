import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Pencil, Plus, Trash2, MessageSquareText } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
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
import { EmptyState, Skeleton } from '@/components/ui/misc';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';

function CannedDialog({ open, onClose, initial }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [v, setV] = useState({
    shortcut: initial?.shortcut ?? '',
    title: initial?.title ?? '',
    body: initial?.body ?? '',
  });
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (initial) await api.patch(`/w/${workspace.id}/canned-responses/${initial.id}`, v);
      else await api.post(`/w/${workspace.id}/canned-responses`, v);
      qc.invalidateQueries({ queryKey: ['canned', workspace.id] });
      toast.success('Saved reply saved');
      onClose();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={initial ? 'Edit saved reply' : 'New saved reply'}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="canned-form" loading={saving}>
            Save
          </Button>
        </>
      }
    >
      <form id="canned-form" onSubmit={save} className="space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
          <Field label="Shortcut" hint="Type /shortcut in a reply" error={errors.shortcut}>
            {(a) => (
              <Input
                {...a}
                value={v.shortcut}
                onChange={(e) => setV({ ...v, shortcut: e.target.value })}
                placeholder="hours"
              />
            )}
          </Field>
          <Field label="Title" error={errors.title}>
            {(a) => (
              <Input
                {...a}
                value={v.title}
                onChange={(e) => setV({ ...v, title: e.target.value })}
                placeholder="Opening hours"
              />
            )}
          </Field>
        </div>
        <Field label="Message" error={errors.body}>
          {(a) => (
            <Textarea
              {...a}
              rows={5}
              value={v.body}
              onChange={(e) => setV({ ...v, body: e.target.value })}
            />
          )}
        </Field>
      </form>
    </Dialog>
  );
}

export default function InboxSettings() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const canManage = ['owner', 'admin'].includes(workspace.role);
  const settings = useQuery({
    queryKey: ['inbox-settings', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/inbox/settings`),
  });
  const canned = useQuery({
    queryKey: ['canned', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/canned-responses`),
  });
  const [rules, setRules] = useState(null);
  const [keywords, setKeywords] = useState('');
  const [dialog, setDialog] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (settings.data && !rules) {
      setRules(settings.data.rules);
      setKeywords(settings.data.rules.handoffKeywords.join(', '));
    }
  }, [settings.data, rules]);
  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const r = await api.patch(`/w/${workspace.id}/inbox/settings`, {
        ...rules,
        handoffKeywords: keywords
          .split(',')
          .map((k) => k.trim())
          .filter((k) => k.length >= 2),
      });
      setRules(r.rules);
      qc.setQueryData(['inbox-settings', workspace.id], (o) => ({ ...o, rules: r.rules }));
      toast.success('Inbox rules saved');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card>
        <form onSubmit={save}>
          <CardHeader>
            <CardTitle>Routing & handoff rules</CardTitle>
            <CardDescription>
              When the AI assistant should bring in a person, and who gets the conversation.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {!rules ? (
              <Skeleton className="h-40" />
            ) : (
              <fieldset disabled={!canManage} className="space-y-5">
                <Field label="Assign conversations that need a person">
                  {(a) => (
                    <Select
                      {...a}
                      value={rules.assignment}
                      onChange={(e) => setRules({ ...rules, assignment: e.target.value })}
                    >
                      <option value="manual">
                        Manually: everyone is notified, anyone can take it
                      </option>
                      <option value="round_robin">
                        Automatically: to the teammate with the fewest open chats
                      </option>
                    </Select>
                  )}
                </Field>
                <div className="divide-y divide-border rounded-lg border border-border px-4">
                  <div className="flex items-center justify-between gap-4 py-3">
                    <div>
                      <p className="text-sm font-medium">Hand off unhappy customers</p>
                      <p className="text-xs text-muted-foreground">
                        Complaints, frustration or angry messages.
                      </p>
                    </div>
                    <Switch
                      label="Hand off unhappy customers"
                      checked={rules.handoffOnNegativeSentiment}
                      onChange={(x) => setRules({ ...rules, handoffOnNegativeSentiment: x })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <div>
                      <p className="text-sm font-medium">Hand off when the AI isn’t sure</p>
                      <p className="text-xs text-muted-foreground">
                        The answer wasn’t in your knowledge base.
                      </p>
                    </div>
                    <Switch
                      label="Hand off when unsure"
                      checked={rules.handoffOnLowConfidence}
                      onChange={(x) => setRules({ ...rules, handoffOnLowConfidence: x })}
                    />
                  </div>
                </div>
                <div className="divide-y divide-border rounded-lg border border-border px-4">
                  <div className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">Ask for a rating when a chat closes</p>
                      <p className="text-xs text-muted-foreground">
                        WhatsApp, Messenger, Instagram and Telegram get “How did we do? Reply 1 to
                        5”. Free inside the 24-hour reply window.
                      </p>
                    </div>
                    <Switch
                      label="Ask for a rating when a chat closes"
                      checked={Boolean(rules.csatChannels)}
                      onChange={(x) => setRules({ ...rules, csatChannels: x })}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">Ask by SMS too</p>
                      <p className="text-xs text-muted-foreground">
                        Each question and thank-you is a paid text message, so this is off by
                        default.
                      </p>
                    </div>
                    <Switch
                      label="Ask by SMS too"
                      checked={Boolean(rules.csatSms)}
                      onChange={(x) => setRules({ ...rules, csatSms: x })}
                    />
                  </div>
                </div>
                <Field
                  label="Always hand off when a customer mentions"
                  hint="Comma separated, e.g. refund, complaint, wholesale"
                  optional
                >
                  {(a) => (
                    <Input
                      {...a}
                      value={keywords}
                      onChange={(e) => setKeywords(e.target.value)}
                      placeholder="refund, complaint, wholesale"
                    />
                  )}
                </Field>
                <Field
                  label="Auto-close quiet conversations"
                  hint="Close open chats with no new message after this many hours (0 = never)"
                >
                  {(a) => (
                    <Input
                      {...a}
                      type="number"
                      min={0}
                      max={720}
                      value={rules.autoCloseHours}
                      onChange={(e) =>
                        setRules({
                          ...rules,
                          autoCloseHours: Math.max(0, Math.min(720, Number(e.target.value) || 0)),
                        })
                      }
                      className="w-32"
                    />
                  )}
                </Field>
              </fieldset>
            )}
          </CardContent>
          {canManage && (
            <CardFooter>
              <Button type="submit" loading={saving}>
                Save rules
              </Button>
            </CardFooter>
          )}
        </form>
      </Card>

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Saved replies</CardTitle>
            <CardDescription>
              Answers your team sends often. Type{' '}
              <kbd className="rounded border border-border px-1">/</kbd> in a reply to insert one.
            </CardDescription>
          </div>
          {workspace.role !== 'viewer' && (
            <Button size="sm" onClick={() => setDialog({ type: 'edit' })}>
              <Plus className="size-4" /> New
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {!canned.data ? (
            <Skeleton className="h-24" />
          ) : !canned.data.responses.length ? (
            <EmptyState
              icon={MessageSquareText}
              title="No saved replies yet"
              description="Save your delivery fees, bank details or opening hours once and reuse them in every chat."
            />
          ) : (
            <ul className="divide-y divide-border">
              {canned.data.responses.map((c) => (
                <li key={c.id} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      <span className="font-mono text-primary">/{c.shortcut}</span> · {c.title}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{c.body}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Used {c.uses} time{c.uses === 1 ? '' : 's'}
                    </p>
                  </div>
                  {workspace.role !== 'viewer' && (
                    <div className="flex">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${c.title}`}
                        onClick={() => setDialog({ type: 'edit', item: c })}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Delete ${c.title}`}
                        onClick={() => setDialog({ type: 'delete', item: c })}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {dialog?.type === 'edit' && (
        <CannedDialog open onClose={() => setDialog(null)} initial={dialog.item} />
      )}
      <ConfirmDialog
        open={dialog?.type === 'delete'}
        onClose={() => setDialog(null)}
        title="Delete this saved reply?"
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          await api.del(`/w/${workspace.id}/canned-responses/${dialog.item.id}`);
          qc.invalidateQueries({ queryKey: ['canned', workspace.id] });
          setDialog(null);
        }}
      />
    </>
  );
}
