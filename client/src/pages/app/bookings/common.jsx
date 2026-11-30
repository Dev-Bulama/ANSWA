import { Plus, Trash2 } from 'lucide-react';
import { SectionTabs } from '@/components/SectionTabs';
import { Badge } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { Input, Switch } from '@/components/ui/form';

export function BookingTabs() {
  return (
    <SectionTabs
      label="Bookings"
      tabs={[
        ['bookings', 'Calendar', true],
        ['bookings/services', 'Services'],
        ['bookings/team', 'Team & hours'],
        ['bookings/settings', 'Settings'],
      ]}
    />
  );
}

export const BOOKING_STATUS = {
  pending_deposit: ['warning', 'Awaiting deposit'],
  confirmed: ['success', 'Confirmed'],
  cancelled: ['danger', 'Cancelled'],
  completed: ['secondary', 'Completed'],
  no_show: ['danger', 'No-show'],
};
export function BookingStatus({ status }) {
  const [v, l] = BOOKING_STATUS[status] ?? ['secondary', status];
  return <Badge variant={v}>{l}</Badge>;
}

export const DAYS = [
  ['mon', 'Monday'],
  ['tue', 'Tuesday'],
  ['wed', 'Wednesday'],
  ['thu', 'Thursday'],
  ['fri', 'Friday'],
  ['sat', 'Saturday'],
  ['sun', 'Sunday'],
];

/** Weekly hours editor: {mon: [["09:00","17:00"]], …}. */
export function HoursEditor({ value, onChange, disabled }) {
  const v = value ?? {};
  const set = (day, ranges) => onChange({ ...v, [day]: ranges });
  return (
    <div className="divide-y divide-border rounded-lg border border-border">
      {DAYS.map(([day, label]) => {
        const ranges = v[day] ?? [];
        const open = ranges.length > 0;
        return (
          <div key={day} className="flex flex-wrap items-center gap-3 px-3 py-2">
            <div className="flex w-36 items-center gap-2">
              <Switch
                label={`Open on ${label}`}
                checked={open}
                disabled={disabled}
                onChange={(on) => set(day, on ? [['09:00', '17:00']] : [])}
              />
              <span className="text-sm">{label}</span>
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {!open && <span className="text-sm text-muted-foreground">Closed</span>}
              {ranges.map(([a, b], i) => (
                <span key={i} className="flex items-center gap-1">
                  <Input
                    type="time"
                    className="h-8 w-28"
                    aria-label={`${label} from`}
                    disabled={disabled}
                    value={a}
                    onChange={(e) =>
                      set(
                        day,
                        ranges.map((r, j) => (j === i ? [e.target.value, r[1]] : r)),
                      )
                    }
                  />
                  <span className="text-muted-foreground">–</span>
                  <Input
                    type="time"
                    className="h-8 w-28"
                    aria-label={`${label} until`}
                    disabled={disabled}
                    value={b}
                    onChange={(e) =>
                      set(
                        day,
                        ranges.map((r, j) => (j === i ? [r[0], e.target.value] : r)),
                      )
                    }
                  />
                  {ranges.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${label} range ${i + 1}`}
                      disabled={disabled}
                      onClick={() =>
                        set(
                          day,
                          ranges.filter((_, j) => j !== i),
                        )
                      }
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </span>
              ))}
              {open && ranges.length < 3 && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() => set(day, [...ranges, ['13:00', '17:00']])}
                  aria-label={`Add a break on ${label}`}
                >
                  <Plus className="size-4" /> Split
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Format a date in the business timezone. */
export function fmt(d, tz, opts) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...opts }).format(new Date(d));
}
export const dayKey = (d, tz) =>
  fmt(d, tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).split('/').reverse().join('-');
