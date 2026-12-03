import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { JsonObject } from '@varin/extension-contract';
import { calendarRange } from '../../../shared/calendar-time.js';
import { digest, sha256 } from '../../../shared/connected-http.js';
import { fields, providerTime } from '../../../shared/provider-network.js';
import { record, string } from '../../../shared/host.js';
import { encode, Graph, rows } from './graph.js';

export const calendarPath = (id: string) => id === 'primary' ? '/me/calendar' : '/me/calendars/' + encode(id);
export const viewPath = (id: string) => id === 'primary' ? '/me/calendarView' : calendarPath(id) + '/calendarView';
export function calendarDeltaPath(range?: { start: string; end: string }, now = Date.now()) {
  const day = 86_400_000;
  // Keep a stable provider window for a week. Graph ties its delta token to the selected dates.
  const anchor = Math.floor(now / (7 * day)) * 7 * day;
  const start = range?.start ?? new Date(anchor - 30 * day).toISOString();
  const end = range?.end ?? new Date(anchor + 97 * day).toISOString();
  return '/me/calendarView/delta?' + new URLSearchParams({ startDateTime: start, endDateTime: end });
}
const dateField = (input: unknown) => {
  const value = fields(input);
  if (typeof value.dateTime !== 'string') return null;
  return { value: value.dateTime, timeZone: typeof value.timeZone === 'string' ? value.timeZone : 'UTC' };
};

function eventRow(calendar: string, event: Record<string, unknown>) {
  const id = string(event.id, 'Calendar event ID');
  const version = typeof event['@odata.etag'] === 'string' ? event['@odata.etag'] : null;
  return { id, title: typeof event.subject === 'string' ? event.subject : '', start: dateField(event.start), end: dateField(event.end),
    allDay: event.isAllDay === true, location: String(fields(event.location).displayName ?? ''),
    description: typeof fields(event.body).content === 'string' ? String(fields(event.body).content) : String(event.bodyPreview ?? ''),
    webUrl: typeof event.webLink === 'string' ? event.webLink : null, status: typeof event.showAs === 'string' ? event.showAs : null,
    cancelled: event.isCancelled === true, seriesId: typeof event.seriesMasterId === 'string' ? event.seriesMasterId : null,
    ...(version && { ref: { calendar, event: id, etag: version } }) };
}

function changes(raw: Record<string, unknown>, create = false) {
  const result: Record<string, unknown> = {};
  if (create || raw.title !== undefined) result.subject = string(raw.title, 'Event title');
  if (typeof raw.description === 'string') result.body = { contentType: 'Text', content: raw.description };
  if (typeof raw.location === 'string') result.location = { displayName: raw.location };
  if (create || raw.start !== undefined || raw.end !== undefined || raw.allDay !== undefined) {
    const { from, until } = calendarRange(raw.start, raw.end);
    if (typeof raw.allDay === 'boolean' && raw.allDay !== from.allDay) throw new Error('All-day events use dates without a time.');
    result.start = { dateTime: from.date.toISOString().slice(0, -1), timeZone: 'UTC' };
    result.end = { dateTime: until.date.toISOString().slice(0, -1), timeZone: 'UTC' };
    result.isAllDay = from.allDay;
  }
  return result;
}

export class OutlookCalendar extends Graph {
  async calendars(signal: AbortSignal) {
    const result = [];
    for await (const page of this.pages('/me/calendars?$select=id,name,isDefaultCalendar,canEdit', signal)) {
      for (const row of page) result.push({ calendar: row.isDefaultCalendar === true ? 'primary' : string(row.id, 'Calendar ID'),
        name: string(row.name, 'Calendar name'), canEdit: row.canEdit === true });
    }
    return result;
  }

  async events(calendar: string, input: Record<string, unknown>, signal: AbortSignal) {
    const { from, until } = calendarRange(input.start, input.end);
    const query = new URLSearchParams({ startDateTime: from.date.toISOString(), endDateTime: until.date.toISOString() });
    const result = [];
    for await (const page of this.pages(viewPath(calendar) + '?' + query, signal)) result.push(...rows(page).map(event => eventRow(calendar, event)));
    return result;
  }

  async create(calendar: string, input: Record<string, unknown>, operation: string, signal: AbortSignal) {
    const event = await this.post(calendarPath(calendar) + '/events', { ...changes(input, true), transactionId: sha256(operation) }, signal);
    return eventRow(calendar, event);
  }

  async edit(raw: unknown, input: Record<string, unknown> | undefined, signal: AbortSignal): Promise<JsonObject> {
    const ref = record(raw), calendar = string(ref.calendar, 'Calendar ID'), id = string(ref.event, 'Calendar event ID');
    const version = string(ref.etag, 'Outlook event version');
    const resource = calendarPath(calendar) + '/events/' + encode(id);
    const response = await this.request(resource, input ? 'PATCH' : 'DELETE', signal, input ? changes(input) : undefined, { 'If-Match': version });
    return input ? eventRow(calendar, await response.json() as Record<string, unknown>) : { calendar, event: id, deleted: true };
  }
}

export function outlookCalendarEvent(raw: Record<string, unknown>, connectionId: string, baseline: number | undefined): VarinIncomingEvent | undefined {
  const calendar = 'primary', removed = Boolean(raw['@removed']), modified = providerTime(raw.lastModifiedDateTime);
  if (baseline !== undefined && (removed || modified < baseline)) return;
  const id = string(raw.id, 'Calendar event ID');
  const attributes = { calendar, change: removed ? 'removed' : 'upsert' };
  const event = removed ? null : eventRow(calendar, raw);
  return { eventId: digest([id, raw['@odata.etag'] ?? null, removed, modified]), objectId: id, occurredAtMs: modified, attributes,
    content: { data: { ...attributes, connectionId, id, event }, parts: [{ kind: 'text', text: event ? 'Calendar event changed: ' + event.title :
      'An event left the watched calendar range.' }] } };
}
