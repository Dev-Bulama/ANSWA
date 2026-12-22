import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';

export function BillingTabs({ agency }) {
  return (
    <SectionTabs
      label="Billing"
      tabs={[
        ['billing', 'Overview', true],
        ['billing/plans', 'Plans'],
        ['billing/referrals', 'Refer & earn'],
        ...(agency ? [['billing/agency', 'Agency']] : []),
      ]}
    />
  );
}

export const STATUS = {
  free: ['secondary', 'Free'],
  trialing: ['warning', 'Free trial'],
  active: ['success', 'Active'],
  past_due: ['danger', 'Payment due'],
  canceled: ['secondary', 'Canceled'],
  agency: ['default', 'Managed by agency'],
};
export function SubStatus({ value }) {
  const [v, l] = STATUS[value] ?? ['secondary', value];
  return <Badge variant={v}>{l}</Badge>;
}

export const LIMIT_LABELS = {
  bots: 'AI assistants',
  seats: 'Team seats',
  ai_messages: 'AI messages / month',
  channels: 'Messaging channels',
  phone_numbers: 'Phone lines',
  voice_minutes: 'Voice minutes / month',
  voice_minutes_ng: 'Nigerian line minutes / month',
  image_credits: 'Image credits / month',
  google_review_replies: 'Google review replies / month',
  kb_pages: 'Knowledge pages',
  kb_files: 'Uploaded files',
  client_workspaces: 'Client workspaces',
};

export const date = (d) =>
  d
    ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';
