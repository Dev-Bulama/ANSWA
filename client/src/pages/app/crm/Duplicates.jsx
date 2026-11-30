import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Copy } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';

export default function Duplicates() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['duplicates', workspace.id],
    queryFn: () => api.get(`/w/${workspace.id}/contacts/duplicates`),
  });
  const merge = async (keep, other) => {
    try {
      await api.post(`/w/${workspace.id}/contacts/${keep}/merge`, { otherId: other });
      toast.success('Merged');
      qc.invalidateQueries({ queryKey: ['duplicates', workspace.id] });
      qc.invalidateQueries({ queryKey: ['contacts', workspace.id] });
    } catch (err) {
      toast.error(err.message);
    }
  };
  return (
    <div>
      <Link
        to={wsPath(workspace, 'contacts')}
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <PageHeader
        title="Possible duplicates"
        description="Contacts that share an email or phone number. Keep one and merge the other into it."
      />
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-40" />
      ) : !q.data.groups.length ? (
        <EmptyState
          icon={Copy}
          title="No duplicates"
          description="New chats, imports and pre-chat forms are de-duplicated automatically."
        />
      ) : (
        <div className="space-y-4">
          {q.data.groups.map((g) => (
            <Card key={g.key} className="p-4">
              <p className="mb-3 text-sm font-medium">Shared: {g.key}</p>
              <ul className="divide-y divide-border">
                {g.contacts.map((c, i) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                    <Link
                      to={wsPath(workspace, `contacts/${c.id}`)}
                      className="min-w-0 flex-1 truncate font-medium hover:underline"
                    >
                      {c.name || 'Unnamed'}
                    </Link>
                    <span className="text-muted-foreground">{formatDate(c.createdAt)}</span>
                    {i === 0 ? (
                      <span className="text-xs text-muted-foreground">Oldest</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => merge(g.contacts[0].id, c.id)}
                      >
                        Merge into oldest
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
