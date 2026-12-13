import { useState } from 'react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert } from '@/components/ui/misc';

const SENDER_RE = /^(?=.*[A-Za-z])[A-Za-z0-9]{3,11}$/;

/** "Send SMS through us" (D-127): one click, no account or API key; optional own sender name. */
export default function PlatformSmsConnect({ option, botId, botPicker, onBack, onDone }) {
  const { workspace } = useWorkspace();
  const [sender, setSender] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const connect = async () => {
    const name = sender.trim();
    if (name && !SENDER_RE.test(name)) {
      setError('3–11 letters or digits, no spaces (for example MyShop).');
      return;
    }
    setBusy(true);
    try {
      const res = await api.post(`/w/${workspace.id}/channels/sms/platform`, {
        senderId: name || undefined,
        botId: botId || undefined,
      });
      onDone(res.channel);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 text-sm">
      {option?.test && (
        <Alert variant="info" title="Test mode">
          Texts are simulated: nothing reaches real phones.
        </Alert>
      )}
      <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
        <li>No SMS account, wallet or API key needed: texts go out through us.</li>
        <li>
          Customers see the sender name{' '}
          <strong className="text-foreground">{option?.senderId}</strong>{' '}
          {option?.ownSender ? 'until your own name is approved.' : '.'}
        </li>
        <li>Texts count against the SMS allowance of your plan.</li>
      </ol>
      {option?.ownSender && (
        <Field
          label="Your sender name (optional)"
          hint="3–11 letters or digits, like your business name. We ask the network for approval; it usually takes 1–3 working days."
          error={error}
        >
          {(a) => (
            <Input
              {...a}
              value={sender}
              maxLength={11}
              placeholder="MyShop"
              onChange={(e) => {
                setSender(e.target.value);
                setError('');
              }}
            />
          )}
        </Field>
      )}
      {botPicker}
      <div className="flex flex-wrap gap-2">
        <Button onClick={connect} loading={busy}>
          Turn on SMS
        </Button>
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}
