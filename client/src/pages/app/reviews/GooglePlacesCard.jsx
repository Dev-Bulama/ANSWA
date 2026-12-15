import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ExternalLink, MapPin, RefreshCw, Search, Star } from 'lucide-react';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Badge } from '@/components/ui/misc';
import { ConfirmDialog } from '@/components/ui/dialog';

/**
 * Google reviews without Business Profile access (D-145): find the listing once, then the latest
 * reviews come in every day with a reply drafted. Hidden while Business Profile is connected.
 */
export default function GooglePlacesCard({ workspace }) {
  const qc = useQueryClient();
  const key = ['reviews-places', workspace.id];
  const [query, setQuery] = useState(workspace.name ?? '');
  const [found, setFound] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/reviews/places`),
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['reviews', workspace.id] });
  };
  const search = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/reviews/places/search`, { query }),
    onSuccess: setFound,
    onError: (e) => toast.error(e.message),
  });
  const pick = useMutation({
    mutationFn: (placeId) =>
      api.post(`/w/${workspace.id}/reviews/places`, { placeId, demo: Boolean(found?.demo) }),
    onSuccess: (r) => {
      toast.success(`Connected. ${r.integration.imported} review(s) brought in.`);
      setFound(null);
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const sync = useMutation({
    mutationFn: () => api.post(`/w/${workspace.id}/reviews/places/sync`),
    onSuccess: () => {
      toast.success('Checked Google for new reviews.');
      refresh();
    },
    onError: (e) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => api.del(`/w/${workspace.id}/reviews/places`),
    onSuccess: () => {
      setConfirm(false);
      refresh();
    },
  });
  const d = q.data;
  if (!d || (d.businessProfile && !d.integration)) return null;
  if (!d.available && !d.demo && !d.integration) return null;
  const i = d.integration;
  return (
    <Card className="mt-4 min-w-0" data-testid="google-places">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-base">Google reviews (quick connect)</CardTitle>
          {i && (
            <Badge variant={i.status === 'error' ? 'danger' : 'success'}>
              {i.status === 'error' ? 'Needs attention' : 'Connected'}
            </Badge>
          )}
          {(i?.demo || (!i && !d.available)) && <Badge variant="secondary">Demo</Badge>}
        </div>
        <CardDescription>
          No Google sign-in needed: find your business and its newest Google reviews come in every
          day with a reply written for you. Copy the reply and post it on Google.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {i?.place ? (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <MapPin className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{i.place.name}</p>
                <p className="truncate text-xs text-muted-foreground">{i.place.address}</p>
              </div>
              {i.place.rating != null && (
                <span className="inline-flex shrink-0 items-center gap-1 text-sm">
                  <Star className="size-4 fill-amber-400 text-amber-400" /> {i.place.rating} (
                  {i.place.total})
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {i.imported} review(s) brought in
              {i.lastSyncedAt ? ` · last checked ${timeAgo(i.lastSyncedAt)}` : ''}
              {i.lastError ? ` · ${i.lastError}` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => sync.mutate()}
                loading={sync.isPending}
              >
                <RefreshCw /> Check now
              </Button>
              <a
                href={i.place.reviewsUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-2 text-sm text-primary hover:underline"
              >
                Reply on Google <ExternalLink className="size-3.5" />
              </a>
              <a
                href={i.place.writeReviewUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 px-2 text-sm text-primary hover:underline"
              >
                Your review link <ExternalLink className="size-3.5" />
              </a>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => setConfirm(true)}
              >
                Disconnect
              </Button>
            </div>
          </>
        ) : (
          <>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (query.trim().length >= 2) search.mutate();
              }}
            >
              <Input
                aria-label="Business name and city"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Business name and city"
              />
              <Button type="submit" loading={search.isPending}>
                <Search /> Find
              </Button>
            </form>
            {found?.places?.length === 0 && (
              <p className="text-sm text-muted-foreground">
                Nothing found. Try the name as it appears on Google Maps, plus your area.
              </p>
            )}
            {found?.places?.map((p) => (
              <div
                key={p.id}
                className="flex min-w-0 items-center gap-3 rounded-lg border border-border p-3"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {p.address}
                    {p.rating != null ? ` · ${p.rating}★ (${p.total})` : ''}
                  </p>
                </div>
                <Button
                  size="sm"
                  className="shrink-0"
                  onClick={() => pick.mutate(p.id)}
                  loading={pick.isPending && pick.variables === p.id}
                >
                  This is us
                </Button>
              </div>
            ))}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => remove.mutate()}
        loading={remove.isPending}
        title="Stop bringing in Google reviews?"
        description="Reviews already here stay."
        confirmLabel="Disconnect"
      />
    </Card>
  );
}
