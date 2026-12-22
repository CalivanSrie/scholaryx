'use strict';

const MAX_OCTETS = 75;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

function escapeText(value) {
  return String(value == null ? '' : value)
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function fold(line) {
  if (Buffer.byteLength(line, 'utf8') <= MAX_OCTETS) return line;
  const parts = [];
  let current = '';
  let size = 0;
  let limit = MAX_OCTETS;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (size + n > limit) {
      parts.push(current);
      current = ' ';
      size = 1;
      limit = MAX_OCTETS;
    }
    current += ch;
    size += n;
  }
  parts.push(current);
  return parts.join('\r\n');
}

const pad = (n) => String(n).padStart(2, '0');

function utcStamp(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

const dateValue = (date) => (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.replace(/-/g, '') : '');
const nextDate = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
const safeUidPart = (v) => String(v || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 160);

function eventLines(e, { stamp, host, origin }) {
  const out = ['BEGIN:VEVENT', `UID:${safeUidPart(e.source)}-${safeUidPart(e.id)}@${host}`, `DTSTAMP:${stamp}`];
  if (e.allDay) {
    const end = e.endDate && e.endDate >= e.startDate ? e.endDate : e.startDate;
    out.push(`DTSTART;VALUE=DATE:${dateValue(e.startDate)}`, `DTEND;VALUE=DATE:${dateValue(nextDate(end))}`);
  } else {
    out.push(`DTSTART:${utcStamp(e.start)}`, `DTEND:${utcStamp(e.end && Date.parse(e.end) > Date.parse(e.start) ? e.end : e.start)}`);
  }
  out.push(`SUMMARY:${escapeText(e.summary)}`);
  if (e.location) out.push(`LOCATION:${escapeText(e.location)}`);
  if (e.url && origin && /^\/[A-Za-z0-9/_.?=&%#-]*$/.test(e.url) && !e.url.startsWith('//')) out.push(`URL:${origin}${e.url}`);
  if (e.cancelled) out.push('STATUS:CANCELLED');
  out.push('TRANSP:OPAQUE', 'END:VEVENT');
  return out;
}

function isValidEvent(e) {
  if (!e || !e.source || !e.id) return false;
  if (e.allDay) return Boolean(dateValue(e.startDate)) && (!e.endDate || Boolean(dateValue(e.endDate)));
  return Boolean(utcStamp(e.start)) && (!e.end || Boolean(utcStamp(e.end)));
}

function renderCalendar({ name, events, now = Date.now(), host = 'scholaryx', origin = '' }) {
  const stamp = utcStamp(now);
  const safeHost = /^[A-Za-z0-9.-]{1,253}$/.test(host) ? host : 'scholaryx';
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Scholaryx//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT6H',
    'X-PUBLISHED-TTL:PT6H',
  ];
  for (const e of events) if (isValidEvent(e)) lines.push(...eventLines(e, { stamp, host: safeHost, origin }));
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

module.exports = { renderCalendar, escapeText, fold, utcStamp, MAX_OCTETS };
