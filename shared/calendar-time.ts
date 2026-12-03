import { string } from './host.js';

export function calendarTime(raw: unknown) {
  const value = string(raw, 'Calendar time');
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const dateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value);
  const date = new Date(value);
  if (!(allDay || dateTime) || !Number.isFinite(date.getTime()) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new Error('Use YYYY-MM-DD for a date or an RFC 3339 datetime with a time zone offset.');
  }
  return { value, date, allDay };
}

export function calendarRange(start: unknown, end: unknown) {
  const from = calendarTime(start), until = calendarTime(end);
  if (from.allDay !== until.allDay || from.date >= until.date) throw new Error('Use matching date types and an end after the start.');
  return { from, until };
}
