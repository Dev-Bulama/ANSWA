import {
  Globe,
  MessageCircle,
  MessageSquare,
  PhoneCall,
  Send,
  Mail,
  MessagesSquare,
  Camera,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export const CHANNELS = {
  web: { label: 'Website chat', icon: Globe },
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  sms: { label: 'SMS', icon: MessageSquare },
  voice: { label: 'Phone', icon: PhoneCall },
  telegram: { label: 'Telegram', icon: Send },
  line: { label: 'LINE', icon: MessageCircle },
  viber: { label: 'Viber', icon: MessageCircle },
  messenger: { label: 'Messenger', icon: MessagesSquare },
  instagram: { label: 'Instagram', icon: Camera },
  email: { label: 'Email', icon: Mail },
};

export function ChannelIcon({ channel, className }) {
  const Icon = CHANNELS[channel]?.icon ?? Globe;
  return (
    <Icon className={cn('size-3.5', className)} aria-label={CHANNELS[channel]?.label ?? channel} />
  );
}

export const TAG_COLORS = {
  gray: 'bg-muted text-muted-foreground',
  red: 'bg-red-500/12 text-red-700 dark:text-red-300',
  orange: 'bg-orange-500/12 text-orange-700 dark:text-orange-300',
  amber: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
  green: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  teal: 'bg-teal-500/12 text-teal-700 dark:text-teal-300',
  blue: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
  violet: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
  pink: 'bg-pink-500/12 text-pink-700 dark:text-pink-300',
};

export function TagPill({ tag, className, onRemove }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 truncate rounded-full px-2 py-0.5 text-xs font-medium',
        TAG_COLORS[tag.color] ?? TAG_COLORS.gray,
        className,
      )}
    >
      <span className="truncate">{tag.name}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${tag.name}`}
          className="opacity-70 hover:opacity-100"
        >
          ×
        </button>
      )}
    </span>
  );
}

export const HANDOFF_LABELS = {
  asked: 'Asked for a person',
  manual: 'Asked for a person',
  abuse: 'Abusive language',
  sentiment: 'Unhappy customer',
  high_value: 'High-value enquiry',
  low_confidence: 'AI wasn’t sure',
  ai_unavailable: 'AI unavailable',
  offline: 'Message out of hours',
  keyword: 'Keyword match',
};

/** Render "@[Name](id)" mentions as bold names. */
export function withMentions(text) {
  const parts = String(text ?? '').split(/(@\[[^\]]+\]\([0-9A-Z]{26}\))/g);
  return parts.map((p, i) => {
    const m = p.match(/^@\[([^\]]+)\]\(/);
    return m ? (
      <strong key={i} className="font-semibold text-primary">
        @{m[1]}
      </strong>
    ) : (
      <span key={i}>{p}</span>
    );
  });
}

export const stripCitations = (s) =>
  String(s ?? '').replace(/\s?(?:\[\d{1,2}\])+(?=[\s.,!?;:)]|$)/g, '');
