import { Link } from 'react-router-dom';
import { Star } from 'lucide-react';
import { formatNumber } from '@/lib/utils';
import { wsPath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import HelpTip from '@/components/HelpTip';

/** Chat ratings (CSAT, D-140): score, AI vs team, the 1–5 spread and the latest bad ratings. */
export default function SatisfactionCard({ s, workspace }) {
  const max = Math.max(1, ...s.breakdown);
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Star className="size-4" aria-hidden /> Customer satisfaction
          <HelpTip>
            After a chat ends, customers are asked to rate it from 1 to 5 stars (website chat, and
            WhatsApp and other messaging apps). The score is the share who gave 4 or 5 stars.
          </HelpTip>
        </CardTitle>
        <CardDescription>
          {s.rated
            ? `${formatNumber(s.rated)} rated chat${s.rated === 1 ? '' : 's'} · average ${s.average}/5`
            : 'No ratings yet in this period.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-3 gap-3 text-center">
          {[
            ['Overall', s.score],
            ['AI only', s.ai.score],
            ['With your team', s.human.score],
          ].map(([label, v]) => (
            <div key={label} className="min-w-0 rounded-lg bg-muted/60 p-3">
              <p className="text-2xl font-semibold">{v == null ? '–' : `${v}%`}</p>
              <p className="truncate text-xs text-muted-foreground">{label}</p>
            </div>
          ))}
        </div>
        {s.rated > 0 && (
          <ul className="space-y-1" aria-label="Ratings by stars">
            {[5, 4, 3, 2, 1].map((n) => (
              <li key={n} className="flex items-center gap-2 text-xs">
                <span className="w-8 shrink-0 text-muted-foreground">{n} ★</span>
                <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                  <span
                    className={`block h-full rounded-full ${n >= 4 ? 'bg-emerald-500' : n === 3 ? 'bg-amber-400' : 'bg-red-500'}`}
                    style={{ width: `${(s.breakdown[n - 1] / max) * 100}%` }}
                  />
                </span>
                <span className="w-8 shrink-0 text-right">{s.breakdown[n - 1]}</span>
              </li>
            ))}
          </ul>
        )}
        {s.low.length > 0 && (
          <div>
            <p className="mb-1.5 text-sm font-medium">Latest low ratings</p>
            <ul className="space-y-1.5 text-sm">
              {s.low.map((r) => (
                <li key={r.conversationId} className="min-w-0">
                  <Link
                    className="block truncate hover:underline"
                    to={wsPath(workspace, `inbox/${r.conversationId}`)}
                  >
                    <span className="font-medium text-red-600 dark:text-red-400">{r.rating}★</span>{' '}
                    {r.name}
                    {r.comment ? `: “${r.comment}”` : ''}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {s.popupChats > 0 && (
          <p className="text-xs text-muted-foreground">
            {formatNumber(s.popupChats)} chat{s.popupChats === 1 ? '' : 's'} started from a website
            popup.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
