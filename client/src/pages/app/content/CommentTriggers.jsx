import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { MessageCircleHeart, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Alert, Badge, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';

const IDEAS = [
  {
    name: 'Price list',
    keywords: 'price, how much, cost',
    dmMessage:
      'Hi {name}! Thanks for asking. Here is our price list. Reply here if you have any questions.',
    publicReply: 'Sent you a message, {name}!',
  },
  {
    name: 'Order link',
    keywords: 'order, buy, want',
    dmMessage: 'Hi {name}! You can order here. Reply to this message if you need help choosing.',
    publicReply: 'Check your messages, {name} 📩',
  },
  {
    name: 'Giveaway',
    keywords: 'giveaway, win, me',
    dmMessage:
      'Hi {name}, you’re in! 🎉 We’ll announce the winner on our page. Reply here with any questions.',
    publicReply: 'You’re in, {name}! Check your messages.',
  },
];

const EMPTY = {
  name: '',
  accountId: '',
  keywords: '',
  match: 'contains',
  network: 'all',
  postId: '',
  dmMessage: '',
  linkUrl: '',
  publicReply: '',
  enabled: true,
};

/** Comment to DM rules (D-142): a keyword in a comment sends that person a private message. */
export default function CommentTriggers({ accounts, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const q = useQuery({
    queryKey: ['social-triggers', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/social/triggers`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['social-triggers', workspace.id] });
  const toggle = useMutation({
    mutationFn: ({ id, enabled }) =>
      api.patch(`/w/${workspace.id}/social/triggers/${id}`, { enabled }),
    onSuccess: refresh,
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/social/triggers/${id}`),
    onSuccess: () => {
      toast.success('Rule deleted');
      setRemoving(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-32" />;
  const rules = q.data.triggers;
  return (
    <div className="space-y-4">
      <Alert variant="info" title="How it works">
        When someone comments a keyword (for example “price”) on your Facebook or Instagram post,
        they get a private message from your Page straight away. When they reply, the chat lands in
        your inbox and your AI carries on. Meta allows one private message per comment, within 7
        days of the comment.
      </Alert>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setEditing({ ...EMPTY })}>
            <Plus /> New rule
          </Button>
          {IDEAS.map((i) => (
            <Button
              key={i.name}
              variant="outline"
              size="sm"
              onClick={() => setEditing({ ...EMPTY, ...i })}
            >
              {i.name}
            </Button>
          ))}
        </div>
      )}
      {!rules.length ? (
        <EmptyState
          icon={MessageCircleHeart}
          title="No comment rules yet"
          description="Add a rule like “comment PRICE and we’ll message you the price list”. Posts that ask people to comment a word get many more comments, and every one becomes a chat."
        />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {rules.map((r) => (
            <Card key={r.id} className="min-w-0 space-y-2 p-4" data-testid="comment-rule">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{r.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.match === 'any'
                      ? 'Any comment'
                      : `${r.match === 'exact' ? 'Comment is exactly' : 'Comment contains'}: ${r.keywords.join(', ')}`}
                    {' · '}
                    {r.network === 'all'
                      ? 'Facebook & Instagram'
                      : r.network === 'facebook'
                        ? 'Facebook'
                        : 'Instagram'}
                    {r.postId ? ' · one post' : ''}
                    {r.accountName ? ` · ${r.accountName}` : ''}
                  </p>
                </div>
                {canManage && (
                  <Switch
                    checked={r.enabled}
                    label={`Turn ${r.name} ${r.enabled ? 'off' : 'on'}`}
                    onChange={(enabled) => toggle.mutate({ id: r.id, enabled })}
                  />
                )}
              </div>
              <p className="line-clamp-3 break-words rounded-md bg-muted p-2 text-sm">
                {r.dmMessage}
                {r.linkUrl ? ` ${r.linkUrl}` : ''}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="secondary">{r.stats.matched} comments</Badge>
                <Badge variant="success">{r.stats.sent} messages sent</Badge>
                {r.stats.failed > 0 && <Badge variant="danger">{r.stats.failed} failed</Badge>}
                {r.lastFiredAt && <span>Last {timeAgo(r.lastFiredAt)}</span>}
                {canManage && (
                  <span className="ml-auto flex gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit ${r.name}`}
                      onClick={() =>
                        setEditing({
                          ...r,
                          keywords: r.keywords.join(', '),
                          accountId: r.accountId ?? '',
                          postId: r.postId ?? '',
                          linkUrl: r.linkUrl ?? '',
                          publicReply: r.publicReply ?? '',
                        })
                      }
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Delete ${r.name}`}
                      onClick={() => setRemoving(r)}
                    >
                      <Trash2 />
                    </Button>
                  </span>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      {rules.length > 0 && <TryRule />}
      {editing && (
        <RuleDialog
          rule={editing}
          accounts={accounts}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        onConfirm={() => remove.mutate(removing.id)}
        loading={remove.isPending}
        destructive
        title="Delete this rule?"
        description={removing ? `“${removing.name}” stops sending messages.` : ''}
        confirmLabel="Delete"
      />
    </div>
  );
}

function RuleDialog({ rule, accounts, onClose, onSaved }) {
  const { workspace } = useWorkspace();
  const [v, setV] = useState(rule);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: v.name,
        accountId: v.accountId || null,
        keywords: v.keywords
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        match: v.match,
        network: v.network,
        postId: v.postId || null,
        dmMessage: v.dmMessage,
        linkUrl: v.linkUrl || null,
        publicReply: v.publicReply || null,
        enabled: v.enabled,
      };
      return v.id
        ? api.patch(`/w/${workspace.id}/social/triggers/${v.id}`, body)
        : api.post(`/w/${workspace.id}/social/triggers`, body);
    },
    onSuccess: () => {
      toast.success('Rule saved');
      onSaved();
    },
    onError: (e) => toast.error(e.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={v.id ? 'Edit comment rule' : 'New comment rule'}
      description="Use {name} for the person’s first name."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save rule
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Rule name">
          <Input value={v.name} onChange={set('name')} placeholder="Price list" />
        </Field>
        <Field label="When a comment">
          <Select value={v.match} onChange={set('match')}>
            <option value="contains">contains a keyword</option>
            <option value="exact">is exactly a keyword</option>
            <option value="any">says anything</option>
          </Select>
        </Field>
        {v.match !== 'any' && (
          <Field
            label="Keywords"
            hint="Separate with commas. Capitals and punctuation don’t matter."
            className="sm:col-span-2"
          >
            <Input value={v.keywords} onChange={set('keywords')} placeholder="price, how much" />
          </Field>
        )}
        <Field label="Message to send privately" className="sm:col-span-2">
          <Textarea rows={4} value={v.dmMessage} onChange={set('dmMessage')} maxLength={900} />
        </Field>
        <Field label="Link to add" optional hint="Price list, shop or booking page.">
          <Input value={v.linkUrl} onChange={set('linkUrl')} placeholder="https://" />
        </Field>
        <Field label="Public reply under the comment" optional>
          <Input
            value={v.publicReply}
            onChange={set('publicReply')}
            placeholder="Sent you a message!"
          />
        </Field>
        <Field label="Page">
          <Select value={v.accountId} onChange={set('accountId')}>
            <option value="">Every connected Page</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.pageName}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Where">
          <Select value={v.network} onChange={set('network')}>
            <option value="all">Facebook and Instagram</option>
            <option value="facebook">Facebook only</option>
            <option value="instagram">Instagram only</option>
          </Select>
        </Field>
        <Field
          label="Only on one post"
          optional
          hint="Paste the post’s link. Leave empty for every post."
          className="sm:col-span-2"
        >
          <Input
            value={v.postId}
            onChange={set('postId')}
            placeholder="https://www.instagram.com/p/…"
          />
        </Field>
      </div>
    </Dialog>
  );
}

function TryRule() {
  const { workspace } = useWorkspace();
  const [text, setText] = useState('');
  const t = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/social/triggers/try`, { text }),
    onError: (e) => toast.error(e.message),
  });
  return (
    <Card className="space-y-3 p-4">
      <p className="font-medium">Try a comment</p>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) t.mutate();
        }}
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="How much is this?"
          aria-label="Test comment"
        />
        <Button type="submit" variant="outline" loading={t.isPending}>
          <Send /> Check
        </Button>
      </form>
      {t.data &&
        (t.data.rule ? (
          <div className="space-y-1 text-sm">
            <p>
              Matches <span className="font-medium">{t.data.rule.name}</span>
              {t.data.rule.postOnly ? ' (on its post only)' : ''}. Ada would get:
            </p>
            <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-2">{t.data.dm}</p>
            {t.data.publicReply && (
              <p className="text-muted-foreground">Public reply: {t.data.publicReply}</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No rule matches. Your AI comment replies (if on) answer it instead.
          </p>
        ))}
    </Card>
  );
}
