import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';

export function ReceptionistTabs() {
  return (
    <SectionTabs
      label="AI Receptionist"
      tabs={[
        ['receptionist', 'Calls', true],
        ['receptionist/test', 'Test call'],
        ['receptionist/numbers', 'Numbers'],
        ['receptionist/leads', 'Leads'],
        ['receptionist/insights', 'Insights'],
        ['receptionist/settings', 'Settings'],
      ]}
    />
  );
}

export const OUTCOMES = {
  answered: ['success', 'Answered'],
  booked: ['success', 'Booked'],
  transferred: ['default', 'Transferred'],
  voicemail: ['warning', 'Voicemail'],
  missed: ['danger', 'Missed'],
  abandoned: ['secondary', 'Hung up'],
  spam: ['secondary', 'Spam'],
};
export function Outcome({ value }) {
  if (!value) return <Badge variant="secondary">In progress</Badge>;
  const [v, l] = OUTCOMES[value] ?? ['secondary', value];
  return <Badge variant={v}>{l}</Badge>;
}

export const duration = (s) => {
  if (s == null) return '—';
  const m = Math.floor(s / 60);
  return m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
};

/** +12145550123 → +1 214 555 0123 (readable, not locale-perfect). */
export function phone(e164) {
  const s = String(e164 ?? '');
  const m = s.match(/^\+1(\d{3})(\d{3})(\d{4})$/);
  if (m) return `+1 (${m[1]}) ${m[2]}-${m[3]}`;
  const n = s.match(/^\+(\d{1,3})(\d{3})(\d{3})(\d+)$/);
  return n ? `+${n[1]} ${n[2]} ${n[3]} ${n[4]}` : s;
}

export function ScoreBadge({ score }) {
  if (score == null) return null;
  const v = score >= 70 ? 'success' : score >= 40 ? 'warning' : 'secondary';
  return <Badge variant={v}>Lead {score}</Badge>;
}

export const msLabel = (ms) =>
  ms == null ? '—' : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.round(ms / 60_000)} min`;
