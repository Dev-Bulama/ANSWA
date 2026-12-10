import { useState } from 'react';
import { AlertTriangle, CheckCircle2, CircleHelp, ExternalLink, FileText } from 'lucide-react';
import { formatDate, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Textarea } from '@/components/ui/form';
import { Badge } from '@/components/ui/misc';

export const TRANSFER_STATUS = {
  awaiting: ['secondary', 'Waiting for payment'],
  claimed: ['warning', 'Customer says paid'],
  confirmed: ['success', 'Confirmed'],
  rejected: ['danger', 'Not received'],
  expired: ['secondary', 'Expired'],
};

export function TransferStatus({ status }) {
  const [v, l] = TRANSFER_STATUS[status] ?? ['secondary', status];
  return <Badge variant={v}>{l}</Badge>;
}

const VERDICT = {
  looks_good: ['success', 'Receipt looks right'],
  warning: ['danger', 'Check carefully'],
  unchecked: ['secondary', 'Not checked automatically'],
};

function CheckIcon({ ok }) {
  if (ok === true) return <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />;
  if (ok === false) return <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" />;
  return <CircleHelp className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
}

/**
 * One bank transfer: what it's for, who says they paid, the receipt, the automatic checks and the
 * Confirm / Not received buttons. Used by the business queue, the order page and Admin → Billing.
 */
export function TransferReview({
  transfer: t,
  onConfirm,
  onReject,
  canAct = true,
  compact = false,
}) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const open = ['awaiting', 'claimed', 'expired'].includes(t.status);
  const [vv, vl] = VERDICT[t.verdict] ?? VERDICT.unchecked;
  const run = async (kind, fn) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
      return true;
    } catch (err) {
      setError(err.fields?.reason ?? err.message);
      return false;
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-lg font-semibold tabular-nums">{t.amountLabel}</p>
          <p className="text-sm text-muted-foreground">
            {t.for?.label}
            {t.for?.customer ? ` · ${t.for.customer}` : ''}
            {t.for?.workspace ? ` · ${t.for.workspace.name}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TransferStatus status={t.status} />
          {t.mode === 'automatic' && <Badge variant="outline">Automatic account</Badge>}
        </div>
      </div>

      {t.status === 'awaiting' && (
        <p className="text-sm text-muted-foreground">
          {t.mode === 'automatic'
            ? 'Waiting for the money to reach the one-time account. It confirms itself.'
            : 'The customer hasn’t told us they’ve paid yet. If the money is already in your account you can confirm it now.'}
        </p>
      )}

      {t.senderName && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Paid from</dt>
          <dd className="min-w-0 break-words font-medium">
            {t.senderName}
            {t.senderBank ? ` (${t.senderBank})` : ''}
          </dd>
          <dt className="text-muted-foreground">Reference</dt>
          <dd className="font-mono">{t.code}</dd>
          {t.claimedAt && (
            <>
              <dt className="text-muted-foreground">Told us</dt>
              <dd title={formatDate(t.claimedAt, { time: true })}>{timeAgo(t.claimedAt)}</dd>
            </>
          )}
          {t.senderNote && (
            <>
              <dt className="text-muted-foreground">Note</dt>
              <dd className="min-w-0 break-words">{t.senderNote}</dd>
            </>
          )}
        </dl>
      )}

      {t.receipt &&
        (t.receipt.mime === 'application/pdf' ? (
          <a
            href={t.receipt.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"
          >
            <FileText className="size-4" /> Open receipt (PDF) <ExternalLink className="size-3.5" />
          </a>
        ) : (
          <a href={t.receipt.url} target="_blank" rel="noreferrer" className="block w-fit">
            <img
              src={t.receipt.url}
              alt={`Receipt sent by ${t.senderName ?? 'the customer'}`}
              className={
                compact
                  ? 'max-h-40 rounded-lg border border-border'
                  : 'max-h-80 max-w-full rounded-lg border border-border'
              }
            />
          </a>
        ))}

      {t.status === 'claimed' && (
        <div className="rounded-lg border border-border p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">Automatic checks</p>
            <Badge variant={vv}>{vl}</Badge>
          </div>
          <ul className="space-y-1.5 text-sm">
            {t.checks.map((c) => (
              <li key={c.key} className="flex gap-2">
                <CheckIcon ok={c.ok} />
                <span className="min-w-0">{c.label}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            Receipts can be edited or faked. Always confirm the money is in your bank app before you
            press Confirm.
          </p>
        </div>
      )}

      {t.status === 'rejected' && t.rejectReason && (
        <p className="text-sm text-danger">Not received: {t.rejectReason}</p>
      )}
      {error && !rejecting && <p className="text-sm text-danger">{error}</p>}

      {canAct && open && (
        <div className="flex flex-wrap gap-2">
          <Button loading={busy === 'confirm'} onClick={() => run('confirm', onConfirm)}>
            <CheckCircle2 className="size-4" /> Money received: confirm
          </Button>
          {t.status !== 'expired' && (
            <Button variant="outline" className="text-danger" onClick={() => setRejecting(true)}>
              Not received
            </Button>
          )}
        </div>
      )}

      <Dialog
        open={rejecting}
        onClose={() => setRejecting(false)}
        title="Money not received?"
        description="We’ll tell the customer and give them a link to pay again."
        footer={
          <>
            <Button variant="outline" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              loading={busy === 'reject'}
              disabled={reason.trim().length < 3}
              onClick={async () => {
                if (await run('reject', () => onReject(reason.trim()))) {
                  setRejecting(false);
                  setReason('');
                }
              }}
            >
              Mark as not received
            </Button>
          </>
        }
      >
        <Field
          label="What should we tell them?"
          hint="For example: “We can’t see this transfer in our account yet.”"
          error={rejecting ? error : null}
        >
          {(a) => (
            <Textarea
              {...a}
              rows={3}
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
      </Dialog>
    </div>
  );
}
