import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { useWorkspace, wsPath } from '@/hooks/useWorkspace';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

/**
 * Any request that hits a plan limit (402 PLAN_LIMIT) opens this, wherever it happened,
 * so the upgrade prompt appears at the exact point of need.
 */
export function UpgradeDialog() {
  const { workspace } = useWorkspace();
  const nav = useNavigate();
  const [err, setErr] = useState(null);
  useEffect(() => {
    const on = (e) => setErr(e.detail);
    window.addEventListener('plan:limit', on);
    return () => window.removeEventListener('plan:limit', on);
  }, []);
  if (!err || !workspace) return null;
  const limit = err.details?.limit;
  const canBuy = [
    'seats',
    'phone_numbers',
    'ai_messages',
    'voice_minutes',
    'image_credits',
  ].includes(limit);
  const go = (path) => {
    setErr(null);
    nav(wsPath(workspace, path));
  };
  return (
    <Dialog
      open
      onClose={() => setErr(null)}
      title="You’ve reached a plan limit"
      footer={
        <>
          <Button variant="outline" onClick={() => setErr(null)}>
            Not now
          </Button>
          {canBuy && (
            <Button variant="outline" onClick={() => go(`billing?addon=${limit}`)}>
              Add more
            </Button>
          )}
          <Button onClick={() => go(`billing/plans?need=${limit ?? ''}`)}>
            <Sparkles className="size-4" /> See plans
          </Button>
        </>
      }
    >
      <p className="text-sm">{err.message}</p>
    </Dialog>
  );
}
