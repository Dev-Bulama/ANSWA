import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ClipboardList } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { EmptyState, Skeleton } from '@/components/ui/misc';

/** Inbox: send one of the workspace's chat forms (D-143) in this conversation. */
export default function FormPicker({ conv, disabled, onSent }) {
  const { workspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(null);
  const q = useQuery({
    queryKey: ['forms', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/forms`),
    enabled: open,
  });
  const forms = (q.data?.forms ?? []).filter((f) => f.enabled);
  const send = async (f) => {
    setSending(f.id);
    try {
      await api.post(`/w/${workspace.id}/conversations/${conv.id}/forms/${f.id}/send`, {});
      toast.success(`“${f.title}” sent`);
      setOpen(false);
      onSent();
    } catch (e) {
      toast.error(e.message);
    } finally {
      setSending(null);
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label="Send a form"
        title="Send a form"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <ClipboardList />
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Send a form"
        description="The customer fills it in without leaving the chat. Their answers appear here."
      >
        {q.isLoading ? (
          <Skeleton className="h-24" />
        ) : !forms.length ? (
          <EmptyState
            icon={ClipboardList}
            title="No forms yet"
            description="Create a quote, booking or feedback form first."
            action={
              <Link className="text-sm underline" to={wsPath(workspace, 'channels/forms')}>
                Create a form
              </Link>
            }
          />
        ) : (
          <ul className="space-y-2">
            {forms.map((f) => (
              <li key={f.id} className="flex min-w-0 items-center gap-2 rounded-lg border p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{f.title}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {f.fields.map((x) => x.label).join(' · ')}
                  </p>
                </div>
                <Button
                  size="sm"
                  className="shrink-0"
                  loading={sending === f.id}
                  onClick={() => send(f)}
                >
                  Send
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </>
  );
}
