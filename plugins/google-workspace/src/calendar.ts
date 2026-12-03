import type { VarinIncomingEvent } from '@varin/extension-sdk';
import { watchDelta, type EventSink } from '../../../shared/event-source.js';
import { digest } from '../../../shared/connected-http.js';
import { readJson, string } from '../../../shared/host.js';
import { fields, providerTime } from '../../../shared/provider-network.js';

export const calendarScope = [
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.calendars.readonly',
].join(' ');

export async function calendarInfo(calendar: string, token: string, signal: AbortSignal) {
  const response = await fetch('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendar), {
    redirect: 'error', signal, headers: { Authorization: 'Bearer ' + token },
  });
  if (!response.ok) throw new Error('Google Calendar did not open the selected calendar (HTTP ' + response.status + ').');
  return readJson(response);
}

function googleEvent(raw: unknown, calendar: string, connectionId: string, baseline: number | undefined): VarinIncomingEvent | undefined {
  const entry = fields(raw), modified = providerTime(entry.updated);
  const removed = entry.status === 'cancelled';
  if (baseline !== undefined && (removed || modified < baseline)) return;
  const id = string(entry.id, 'Google Calendar event ID'), title = typeof entry.summary === 'string' ? entry.summary : '';
  const attributes = { calendar, change: removed ? 'removed' : 'upsert' };
  const event = removed ? null : { title, start: entry.start ?? null, end: entry.end ?? null,
    seriesId: typeof entry.recurringEventId === 'string' ? entry.recurringEventId : null,
    url: typeof entry.htmlLink === 'string' ? entry.htmlLink : null };
  const eventId = digest([id, entry.etag, modified, removed]);
  return { eventId, objectId: id, occurredAtMs: modified, attributes,
    content: { data: { ...attributes, connectionId, id, event } as VarinIncomingEvent['content']['data'],
      parts: [{ kind: 'text', text: removed ? 'Google Calendar event cancelled.' : 'Google Calendar event changed: ' + title }] } };
}

export async function watchCalendar(calendar: string, connectionId: string, initial: string | null, access: () => Promise<string>,
  owner: EventSink, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  type Cursor = { sync?: string; page?: string; from?: number };
  return watchDelta<Cursor>(initial, () => ({ from: Date.now() }), owner, signal, async state => {
    const from = state.from;
    const query = new URLSearchParams({ showDeleted: 'true', fields: 'items(id,etag,summary,start,end,recurringEventId,htmlLink,status,updated),nextPageToken,nextSyncToken' });
    if (state.sync) query.set('syncToken', state.sync);
    if (state.page) query.set('pageToken', state.page);
    const response = await fetcher('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendar) + '/events?' + query,
      { redirect: 'error', signal, headers: { Authorization: 'Bearer ' + await access() } });
    if (response.status === 410 && state.sync) {
      await response.body?.cancel();
      return { reset: { from: Date.now() } };
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Google Calendar could not sync changes (HTTP ' + response.status + ').');
    }
    const page = await readJson(response);
    const events = (Array.isArray(page.items) ? page.items : []).map(item => googleEvent(item, calendar, connectionId, from))
      .filter(event => event !== undefined);
    const checkpoint: Cursor = typeof page.nextPageToken === 'string' ? { ...state, page: page.nextPageToken } :
      { sync: string(page.nextSyncToken, 'Next Google Calendar sync token') };
    return { events, checkpoint, more: !!checkpoint.page };
  });
}
