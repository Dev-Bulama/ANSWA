import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

export function EmailTabs() {
  return (
    <SectionTabs
      label="Business Email"
      tabs={[
        ['email', 'Mail', true],
        ['email/domains', 'Domains'],
        ['email/settings', 'Settings'],
      ]}
    />
  );
}

export const RECORD_STATUS = {
  ok: { label: 'Found', variant: 'success', hint: 'This record is set up correctly.' },
  propagating: {
    label: 'Propagating',
    variant: 'warning',
    hint: 'Some DNS servers already see it. It usually finishes within an hour.',
  },
  wrong: {
    label: 'Wrong value',
    variant: 'danger',
    hint: 'A record exists but its value doesn’t match. Edit it to the value shown.',
  },
  missing: {
    label: 'Not found',
    variant: 'secondary',
    hint: 'Add this record at your DNS provider.',
  },
};

export function RecordStatus({ status }) {
  const s = RECORD_STATUS[status] ?? RECORD_STATUS.missing;
  return (
    <Badge variant={s.variant} title={s.hint}>
      {status === 'ok' && <Check className="size-3" aria-hidden />}
      {s.label}
    </Badge>
  );
}

export const DOMAIN_STATUS = {
  setup: ['Setting up', 'secondary'],
  verifying: ['Checking DNS', 'warning'],
  active: ['Active', 'success'],
  paused: ['Sending paused', 'danger'],
};

export function DomainStatus({ domain }) {
  const [label, variant] = DOMAIN_STATUS[domain.status] ?? DOMAIN_STATUS.setup;
  return <Badge variant={variant}>{label}</Badge>;
}

export const PURPOSE_LABEL = {
  ownership: 'Ownership',
  dkim: 'DKIM (signature)',
  return_path: 'Bounce address',
  provider: 'Provider verification',
  mx: 'Receiving (MX)',
  spf: 'SPF (allowed senders)',
  dmarc: 'DMARC (policy)',
};

/** A value with a one-click copy button (DNS hosts and values). */
export function CopyValue({ value, label, className, mono = true }) {
  const [done, setDone] = useState(false);
  return (
    <span className={cn('flex min-w-0 items-start gap-1.5', className)}>
      <code
        className={cn(
          'min-w-0 flex-1 break-all rounded bg-muted px-1.5 py-0.5 text-xs',
          !mono && 'font-sans',
        )}
      >
        {value}
      </code>
      <button
        type="button"
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label={`Copy ${label}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(String(value));
            setDone(true);
            setTimeout(() => setDone(false), 1500);
          } catch {
            toast.error('Couldn’t copy. Select the text and copy it instead.');
          }
        }}
      >
        {done ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
      </button>
    </span>
  );
}

/** "Ada Obi <ada@x.com>" → readable name. */
export const who = (a) => (a?.name ? a.name : (a?.address ?? ''));
export const addrList = (list) => (list ?? []).map(who).join(', ');

/** Parse "a@x.com, Ada <b@y.com>" into [{address, name}]. Returns null for invalid input. */
export function parseRecipients(text) {
  const parts = String(text ?? '')
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];
  for (const p of parts) {
    const m = p.match(/^(.*)<\s*([^>]+)\s*>$/);
    const address = (m ? m[2] : p).trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return null;
    out.push({ address, name: m ? m[1].trim().replace(/^"|"$/g, '') : '' });
  }
  return out;
}
export const formatRecipients = (list) =>
  (list ?? []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');

export const escapeHtml = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const textToHtml = (t) =>
  String(t ?? '')
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
