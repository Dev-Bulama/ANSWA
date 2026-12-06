import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, FlaskConical } from 'lucide-react';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, ErrorState, Skeleton } from '@/components/ui/misc';

/**
 * Test mode stand-in for Gupshup's WhatsApp signup window (D-085). Opened by the connect dialog in a
 * new window; finishing it marks the number live, which the dialog notices on its next check.
 */
export default function TestSignup() {
  const { channelId } = useParams();
  const { workspace } = useWorkspace();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState(null);
  const q = useQuery({
    queryKey: ['channel', workspace.id, channelId],
    queryFn: () => api.get(`/w/${workspace.id}/channels/${channelId}`),
  });
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />;
  if (q.isLoading) return <Skeleton className="h-64 rounded-xl" />;
  const ch = q.data.channel;

  const finish = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(`/w/${workspace.id}/channels/${channelId}/partner/test-finish`);
      setDone(true);
      // Opened as a pop-up: close it so the business lands back on the dialog.
      setTimeout(() => window.opener && window.close(), 1500);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md py-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            WhatsApp signup{' '}
            <Badge variant="secondary">
              <FlaskConical className="size-3" aria-hidden /> Test mode
            </Badge>
          </CardTitle>
          <CardDescription>
            Stands in for WhatsApp’s real signup (Facebook login and a code sent to the number).
            Nothing is created on WhatsApp.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {done || ch.status === 'active' ? (
            <Alert variant="success" title="Signup finished">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="size-4" aria-hidden /> {ch.address} is live. You can close
                this window.
              </span>
            </Alert>
          ) : ch.signup?.testMode ? (
            <form className="space-y-4" onSubmit={finish} noValidate>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Business</dt>
                <dd className="truncate">{ch.name.replace(/^WhatsApp · /, '')}</dd>
                <dt className="text-muted-foreground">Number</dt>
                <dd>{ch.address}</dd>
              </dl>
              <Field label="Verification code" hint="Any 6 digits in test mode.">
                {(a) => (
                  <Input
                    {...a}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  />
                )}
              </Field>
              {error && <Alert variant="danger">{error}</Alert>}
              <Button type="submit" loading={busy} disabled={code.length !== 6}>
                Verify and finish
              </Button>
            </form>
          ) : (
            <Alert variant="warning" title="Not a test signup">
              This number signs up through WhatsApp’s real signup window.
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
