import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useMe } from '@/hooks/useSession';
import { Alert } from '@/components/ui/misc';
import { buttonVariants } from '@/components/ui/button';

/**
 * 360dialog sends the business back here after its signup popup with
 * ?client=…&channels=[…]. We finish the connection in the workspace that
 * started it and open the new channel.
 */
export default function Dialog360Callback() {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const started = useRef(false);
  const q = new URLSearchParams(window.location.search);
  const client = q.get('client');
  const channels = q.get('channels');

  let pending = null;
  try {
    pending = JSON.parse(localStorage.getItem('answa.d360.pending') ?? 'null');
  } catch {
    pending = null;
  }
  const wsId =
    me?.workspaces?.find((w) => w.id === pending?.ws)?.id ?? me?.workspaces?.[0]?.id ?? null;

  useEffect(() => {
    if (started.current || !wsId) return;
    started.current = true;
    if (!client || !channels) {
      setError('360dialog didn’t send back a number. Try connecting again.');
      return;
    }
    api
      .post(`/w/${wsId}/channels/whatsapp/360dialog`, {
        client,
        channels,
        ...(pending?.botId ? { botId: pending.botId } : {}),
      })
      .then((r) => {
        try {
          localStorage.removeItem('answa.d360.pending');
        } catch {
          // ignore
        }
        navigate(`/app/w/${wsId}/channels/m/${r.channels[0].id}`, { replace: true });
      })
      .catch((err) => setError(err.message));
  }, [wsId, client, channels, pending?.botId, navigate]);

  return (
    <div className="mx-auto grid min-h-[60vh] max-w-md place-items-center p-6">
      {error ? (
        <div className="space-y-4">
          <Alert variant="danger" title="We couldn’t finish connecting WhatsApp">
            {error}
          </Alert>
          {wsId && (
            <Link to={`/app/w/${wsId}/channels`} className={buttonVariants()}>
              Back to channels
            </Link>
          )}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-muted-foreground" role="status">
          <Loader2 className="size-5 animate-spin" aria-hidden /> Connecting your WhatsApp number…
        </p>
      )}
    </div>
  );
}
