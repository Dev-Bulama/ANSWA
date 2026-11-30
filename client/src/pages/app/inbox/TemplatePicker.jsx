import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileCheck2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { EmptyState, Skeleton } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const fill = (body, vars) => body.replace(/\{\{(\d+)\}\}/g, (m, i) => vars[Number(i) - 1] || m);

/** Pick an approved WhatsApp template, fill its variables and send it. */
export default function TemplatePicker({ open, onClose, conv, channel, onSent }) {
  const { workspace } = useWorkspace();
  const base = `/w/${workspace.id}/inbox/conversations/${conv.id}`;
  const q = useQuery({
    queryKey: ['conv-templates', workspace.id, conv.id],
    queryFn: () => api.get(`${base}/templates`),
    enabled: open,
  });
  const [picked, setPicked] = useState(null);
  const [vars, setVars] = useState([]);
  const [sending, setSending] = useState(false);
  const t = useMemo(() => q.data?.templates.find((x) => x.id === picked) ?? null, [q.data, picked]);

  const choose = (tpl) => {
    setPicked(tpl.id);
    // Pre-fill {{1}} with the customer's first name when it looks like a greeting.
    const first = (conv.contact?.name ?? '').split(' ')[0];
    setVars(
      Array.from({ length: tpl.variables }, (_, i) =>
        i === 0 && /^(hi|hello|dear)\b/i.test(tpl.body) ? first : '',
      ),
    );
  };
  const send = async () => {
    setSending(true);
    try {
      await api.post(`${base}/template`, { templateId: t.id, variables: vars });
      toast.success('Template sent');
      onSent();
      onClose();
      setPicked(null);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Send a WhatsApp template"
      description="Approved templates can start or restart a conversation, even after the 24-hour window closes."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={send} loading={sending} disabled={!t || vars.some((v) => !v.trim())}>
            Send template
          </Button>
        </>
      }
    >
      {q.isLoading ? (
        <Skeleton className="h-32" />
      ) : !q.data?.templates.length ? (
        <EmptyState
          icon={FileCheck2}
          title="No approved templates yet"
          description={`Create one under Channels → ${channel?.name ?? 'WhatsApp'} → Templates. Approval usually takes minutes, sometimes up to a day.`}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
          <ul className="space-y-1" aria-label="Templates">
            {q.data.templates.map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => choose(x)}
                  aria-pressed={picked === x.id}
                  className={cn(
                    'w-full rounded-lg border px-3 py-2 text-left text-sm transition-colors',
                    picked === x.id
                      ? 'border-primary bg-primary/8'
                      : 'border-border hover:bg-muted',
                  )}
                >
                  <span className="block truncate font-medium">{x.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {x.category.toLowerCase()} · {x.language}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {t ? (
            <div className="min-w-0 space-y-3">
              <div className="rounded-xl bg-[#e7ffdb] p-3 text-sm text-neutral-900 shadow-sm dark:bg-emerald-900/40 dark:text-emerald-50">
                {t.header && <p className="mb-1 font-semibold">{t.header}</p>}
                <p className="whitespace-pre-wrap break-words">{fill(t.body, vars)}</p>
                {t.footer && <p className="mt-1 text-xs opacity-70">{t.footer}</p>}
                {t.buttons.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5 border-t border-black/10 pt-2">
                    {t.buttons.map((b) => (
                      <span
                        key={b.text}
                        className="rounded-md bg-white/70 px-2 py-0.5 text-xs text-sky-700 dark:bg-white/10 dark:text-sky-300"
                      >
                        {b.text}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {vars.map((v, i) => (
                <Field
                  key={i}
                  label={`Variable {{${i + 1}}}`}
                  hint={t.examples[i] ? `e.g. ${t.examples[i]}` : undefined}
                >
                  {(a) => (
                    <Input
                      {...a}
                      value={v}
                      maxLength={200}
                      onChange={(e) =>
                        setVars((list) => list.map((x, j) => (j === i ? e.target.value : x)))
                      }
                    />
                  )}
                </Field>
              ))}
            </div>
          ) : (
            <p className="self-center text-sm text-muted-foreground">
              Choose a template to preview it.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
