import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Heart, Images, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs } from '@/components/ui/tabs';
import { Pagination } from '@/components/ui/table';
import { CopyButton } from '@/pages/app/channels/common';
import { ContentTabs, useContentMeta } from './common';
import { ImageCard } from './ImageCard';

export default function Gallery() {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const meta = useContentMeta(workspace);
  const [filter, setFilter] = useState('image');
  const [page, setPage] = useState(1);
  const qs = filter === 'favourites' ? 'favourites=1' : `kind=${filter}`;
  const q = useQuery({
    queryKey: ['content-items', workspace.id, filter, page],
    queryFn: () => api.get(`/w/${workspace.id}/content/items?${qs}&page=${page}`),
  });
  const del = useMutation({
    mutationFn: (id) => api.del(`/w/${workspace.id}/content/items/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['content-items', workspace.id] }),
  });
  const fav = useMutation({
    mutationFn: (i) =>
      api.patch(`/w/${workspace.id}/content/items/${i.id}`, { favourite: !i.favourite }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['content-items', workspace.id] }),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const langLabel = (k) => meta.data?.languages.find((l) => l.key === k)?.label ?? k;
  return (
    <div>
      <PageHeader
        title="Content Studio"
        description="Everything you’ve created, ready to download and reuse."
      />
      <ContentTabs />
      <Tabs
        className="mb-4"
        value={filter}
        onChange={(v) => {
          setFilter(v);
          setPage(1);
        }}
        tabs={[
          { value: 'image', label: 'Images' },
          { value: 'copy', label: 'Copy' },
          { value: 'favourites', label: 'Favourites' },
        ]}
      />
      {!q.data ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : !q.data.items.length ? (
        <EmptyState
          icon={Images}
          title="Nothing here yet"
          description="Images and copy you create are saved here automatically."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {q.data.items.map((i) =>
              i.kind === 'image' ? (
                <ImageCard key={i.id} item={i} workspace={workspace} meta={meta.data} compact />
              ) : (
                <Card key={i.id} className="min-w-0">
                  <CardContent className="space-y-2 pt-4">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">{langLabel(i.language)}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {formatDate(i.createdAt)}
                      </span>
                    </div>
                    <p className="line-clamp-6 text-sm whitespace-pre-wrap break-words">{i.body}</p>
                    <div className="flex gap-1">
                      <CopyButton text={i.body} />
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={i.favourite ? 'Remove from favourites' : 'Add to favourites'}
                        aria-pressed={i.favourite}
                        onClick={() => fav.mutate(i)}
                      >
                        <Heart
                          className={i.favourite ? 'size-4 fill-current text-rose-500' : 'size-4'}
                        />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="ml-auto"
                        aria-label="Delete"
                        onClick={() => del.mutate(i.id)}
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ),
            )}
          </div>
          <Pagination page={page} per={24} total={q.data.total} onPage={setPage} />
        </>
      )}
    </div>
  );
}
