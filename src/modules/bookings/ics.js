/** RFC 5545 calendar invite for a booking (download link + email). */
const esc = (s) =>
  String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
const stamp = (d) =>
  new Date(d)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
/** Lines longer than 75 octets are folded (CRLF + space). */
const fold = (line) => {
  const out = [];
  let s = line;
  while (Buffer.byteLength(s) > 75) {
    let cut = 75;
    while (Buffer.byteLength(s.slice(0, cut)) > 75) cut--;
    out.push(s.slice(0, cut));
    s = ` ${s.slice(cut)}`;
  }
  out.push(s);
  return out.join('\r\n');
};

export function bookingIcs({
  booking,
  service,
  business,
  staffName = null,
  manageUrl,
  host = 'bookings',
}) {
  const cancelled = booking.status === 'cancelled';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bookings//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${cancelled ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${booking.public_id}@${host}`,
    `SEQUENCE:${booking.reschedules ?? 0}`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART:${stamp(booking.starts_at)}`,
    `DTEND:${stamp(booking.ends_at)}`,
    `SUMMARY:${esc(`${service.name} · ${business}`)}`,
    `DESCRIPTION:${esc(`${staffName ? `With ${staffName}. ` : ''}Manage your booking: ${manageUrl}`)}`,
    service.location ? `LOCATION:${esc(service.location)}` : null,
    `URL:${manageUrl}`,
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(service.name)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ].filter(Boolean);
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
