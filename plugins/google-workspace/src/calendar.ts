import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { EventSink } from '../../../shared/enterprise-host.js';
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
  const eventId = createHash('sha256').update(JSON.stringify([id, entry.etag, modified, removed])).digest('hex');
  return { eventId, objectId: id, occurredAtMs: modified, attributes,
    content: { data: { ...attributes, connectionId, id, event } as VarinIncomingEvent['content']['data'],
      parts: [{ kind: 'text', text: removed ? 'Google Calendar event cancelled.' : 'Google Calendar event changed: ' + title }] } };
}

export async function watchCalendar(calendar: string, connectionId: string, initial: string | null, access: () => Promise<string>,
  owner: EventSink, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  type Cursor = { sync?: string; page?: string; from?: number };
  let cursor = initial, state: Cursor = initial ? JSON.parse(initial) as Cursor : { from: Date.now() };
  let ready = false;
  while (!signal.aborted) {
    const from = state.from;
    const query = new URLSearchParams({ showDeleted: 'true', fields: 'items(id,etag,summary,start,end,recurringEventId,htmlLink,status,updated),nextPageToken,nextSyncToken' });
    if (state.sync) query.set('syncToken', state.sync);
    if (state.page) query.set('pageToken', state.page);
    const response = await fetcher('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendar) + '/events?' + query,
      { redirect: 'error', signal, headers: { Authorization: 'Bearer ' + await access() } });
    if (response.status === 410 && state.sync) {
      await response.body?.cancel();
      const cutoff = Date.now();
      state = { from: cutoff };
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(state), coverage: { kind: 'from', fromMs: cutoff }, events: [] })).cursor;
      ready = true;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Google Calendar could not sync changes (HTTP ' + response.status + ').');
    }
    const page = await readJson(response);
    for (const item of Array.isArray(page.items) ? page.items : []) {
      const event = googleEvent(item, calendar, connectionId, from);
      if (event) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [event] })).cursor;
    }
    state = typeof page.nextPageToken === 'string' ? { ...state, page: page.nextPageToken } : { sync: string(page.nextSyncToken, 'Next Google Calendar sync token') };
    const checkpoint = JSON.stringify(state);
    if (!ready || cursor !== checkpoint) {
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: checkpoint,
        ...(!ready && from !== undefined && { coverage: { kind: 'from', fromMs: from } }), events: [] })).cursor;
      ready = true;
    }
    if (!state.page) await delay(30_000, undefined, { signal });
  }
}
