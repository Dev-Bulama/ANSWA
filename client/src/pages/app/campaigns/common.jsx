import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';

export function CampaignTabs() {
  return (
    <SectionTabs
      label="Campaigns"
      tabs={[
        ['campaigns', 'Broadcasts', true],
        ['campaigns/drips', 'Drip sequences'],
        ['campaigns/bulk-sms', 'Bulk SMS'],
        ['campaigns/sms-agent', 'SMS agent'],
        ['campaigns/bulk-email', 'Bulk email'],
        ['campaigns/whatsapp-ads', 'WhatsApp ads'],
      ]}
    />
  );
}

export const STATUS = {
  draft: ['secondary', 'Draft'],
  scheduled: ['warning', 'Scheduled'],
  sending: ['default', 'Sending'],
  paused: ['warning', 'Paused'],
  sent: ['success', 'Sent'],
  cancelled: ['secondary', 'Cancelled'],
};
export function CampaignStatus({ value }) {
  const [v, l] = STATUS[value] ?? ['secondary', value];
  return <Badge variant={v}>{l}</Badge>;
}

export const CHANNEL_LABEL = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'Email' };
export const pct = (n) =>
  `${Number(n ?? 0).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;

/** Mirror of the server's personalisation, for live previews. */
export function preview(
  text,
  contact = { name: 'Ada Obi', city: 'Lagos' },
  business = 'Your business',
) {
  const first = String(contact.name ?? '').split(/\s+/)[0];
  const values = {
    first_name: first,
    name: contact.name ?? '',
    business,
    city: contact.city ?? '',
    phone: '+234 803 000 0000',
    email: 'ada@example.com',
  };
  return String(text ?? '').replace(
    /\{\{\s*([\w.]+)\s*(?:\|\s*([^}]*))?\}\}/g,
    (all, k, fb = '') =>
      k in values ? values[k] || fb.trim() : k.startsWith('field.') ? fb.trim() : all,
  );
}

export function smsSegments(text) {
  const s = String(text ?? '');
  const gsm =
    /^[\n\r @£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/.test(
      s,
    );
  const [one, many] = gsm ? [160, 153] : [70, 67];
  return {
    chars: s.length,
    segments: s.length <= one ? 1 : Math.ceil(s.length / many),
    unicode: !gsm,
  };
}
