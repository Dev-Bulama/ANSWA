import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ShoppingBag } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input, Switch } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';
import { CopyButton } from './common';

/** WhatsApp catalogue (D-143): Meta feed URL + the catalogue ID linked to this number. */
export default function CatalogCard({ ch, canManage }) {
  const { workspace } = useWorkspace();
  const qc = useQueryClient();
  const key = ['channel-catalog', workspace.id, ch.id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api.get(`/w/${workspace.id}/channels/${ch.id}/catalog`),
  });
  const [id, setId] = useState('');
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (q.data) {
      setId(q.data.catalog.catalogId ?? '');
      setOn(q.data.catalog.catalogMessages);
    }
  }, [q.data]);
  const save = useMutation({
    mutationFn: (body) => api.put(`/w/${workspace.id}/channels/${ch.id}/catalog`, body),
    onSuccess: () => {
      toast.success('Catalogue saved');
      qc.invalidateQueries({ queryKey: key });
    },
    onError: (e) => toast.error(e.message),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (!q.data) return <Skeleton className="h-48" />;
  const c = q.data.catalog;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShoppingBag className="size-5 text-primary" /> WhatsApp catalogue
          {c.catalogId ? (
            <Badge variant="success">Linked</Badge>
          ) : (
            <Badge variant="secondary">Not linked</Badge>
          )}
        </CardTitle>
        <CardDescription>
          Customers browse your products and build a cart inside WhatsApp. When they send the cart,
          it lands in your shop and they get the checkout link straight away.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!c.supported && (
          <Alert variant="warning" title="Not available on this connection">
            This WhatsApp provider can’t send catalogue messages. Your AI still shows products as
            cards with an “Add to cart” button.
          </Alert>
        )}
        {!c.shopOn && (
          <Alert variant="warning" title="Turn on your shop first">
            Add products in{' '}
            <Link className="underline" to={wsPath(workspace, 'orders/products')}>
              Products
            </Link>
            .
          </Alert>
        )}
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>
            In Meta Commerce Manager, create a catalogue and choose <b>Data feed</b> →{' '}
            <b>Scheduled feed</b>, then paste this link and pick “Daily”. Products with a photo are
            included.
            <div className="mt-1 flex min-w-0 items-center gap-2 rounded-md bg-muted px-2 py-1 text-xs">
              <span className="min-w-0 flex-1 truncate">{c.feedUrl}</span>
              <CopyButton text={c.feedUrl} />
            </div>
          </li>
          <li>
            In WhatsApp Manager, open <b>Catalogue</b> and connect it to this number.
          </li>
          <li>Paste the catalogue ID (the long number in Commerce Manager) below.</li>
        </ol>
        {canManage && c.supported && (
          <form
            className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ catalogId: id.trim(), catalogMessages: on });
            }}
          >
            <Field label="Catalogue ID">
              <Input
                value={id}
                onChange={(e) => setId(e.target.value)}
                placeholder="123456789012345"
                inputMode="numeric"
              />
            </Field>
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
            <div className="flex items-center gap-3 text-sm sm:col-span-2">
              <Switch checked={on} onChange={setOn} label="Show products as catalogue messages" />
              <span>Show products as catalogue messages (off: product cards)</span>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
