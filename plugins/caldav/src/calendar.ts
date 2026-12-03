import ICAL from 'ical.js';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { JsonObject } from '@varin/extension-contract';
import type { EventSink } from '../../../shared/enterprise-host.js';
import { calendarRange } from '../../../shared/calendar-time.js';
import { record, string } from '../../../shared/host.js';
import { Dav, DavError, document, escapeXml } from './dav.js';

type CalendarRange = ReturnType<typeof calendarRange>;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const stamp = (date: Date) => date.toISOString().replace(/[-:]|\.\d{3}/g, '');
const iCalTime = (time: CalendarRange['from']) => time.allDay ? ICAL.Time.fromDateString(time.value) : ICAL.Time.fromJSDate(time.date, true);
const properties = (source: string) => new ICAL.Component(ICAL.parse(source));

function calendarItems(source: string, calendar: string, url: string, etag: string) {
  return properties(source).getAllSubcomponents('vevent').map(component => {
    const event = new ICAL.Event(component);
    const recurrence = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null;
    const start = event.startDate, end = event.endDate;
    // Keep a wall-clock time and its zone together, even if the server uses a custom VTIMEZONE.
    const timezone = start?.zone?.tzid ?? component.getFirstProperty('dtstart')?.getParameter('tzid') ?? null;
    const endTimezone = end?.zone?.tzid ?? component.getFirstProperty('dtend')?.getParameter('tzid') ?? timezone;
    return { uid: event.uid, title: event.summary ?? '', description: event.description ?? '', location: event.location ?? '',
      start: start?.toString() ?? null, end: end?.toString() ?? null, allDay: Boolean(start?.isDate), timezone, endTimezone,
      recurrenceId: recurrence?.toString() ?? null, recurring: Boolean(recurrence || event.isRecurring()),
      ...(etag && !recurrence && { ref: { calendar, event: url, etag } }) };
  });
}

function patchEvent(event: ICAL.Event, changes: Record<string, unknown>, create = false) {
  if (create || typeof changes.title === 'string') event.summary = string(changes.title, 'Event title');
  if (typeof changes.description === 'string') event.description = changes.description;
  if (typeof changes.location === 'string') event.location = changes.location;
  if (create || changes.start !== undefined || changes.end !== undefined || changes.allDay !== undefined) {
    const times = calendarRange(changes.start, changes.end);
    if (typeof changes.allDay === 'boolean' && changes.allDay !== times.from.allDay) throw new Error('All-day events use dates without a time.');
    event.startDate = iCalTime(times.from);
    event.endDate = iCalTime(times.until);
  }
  const now = ICAL.Time.fromJSDate(new Date(), true);
  event.component.updatePropertyWithValue('dtstamp', now);
  event.component.updatePropertyWithValue('last-modified', now);
}

export class Calendar extends Dav {
  #eventUrl(calendar: string, event: string) {
    const collection = new URL(this.url(calendar));
    const resource = new URL(this.url(event));
    const prefix = collection.pathname.replace(/\/?$/, '/');
    const suffix = resource.pathname.slice(prefix.length);
    if (resource.origin !== collection.origin || !resource.pathname.startsWith(prefix) || !suffix || suffix.includes('/'))
      throw new Error('Use an event reference returned for this calendar.');
    return resource.href;
  }

  async query(calendar: string, range: CalendarRange, expand: boolean, signal: AbortSignal) {
    const start = stamp(range.from.date), end = stamp(range.until.date);
    const criteria = 'start="' + start + '" end="' + end + '"';
    const data = expand ? '<C:calendar-data><C:expand ' + criteria + '/></C:calendar-data>' : '<C:calendar-data/>';
    const body = document('C:calendar-query', '<D:prop><D:getetag/>' + data + '</D:prop><C:filter><C:comp-filter name="VCALENDAR">' +
      '<C:comp-filter name="VEVENT"><C:time-range ' + criteria + '/></C:comp-filter></C:comp-filter></C:filter>');
    const result = await this.report(calendar, 'REPORT', body, signal, '1');
    return result.entries.flatMap(row => typeof row.properties['calendar-data'] === 'string'
      ? calendarItems(row.properties['calendar-data'], calendar, row.url, String(row.properties.getetag ?? '')) : []);
  }

  async create(calendar: string, changes: Record<string, unknown>, operation: string, signal: AbortSignal) {
    const component = new ICAL.Component(['vcalendar', [], []]);
    component.updatePropertyWithValue('prodid', '-//Varin//CalDAV//EN');
    component.updatePropertyWithValue('version', '2.0');
    const event = new ICAL.Event(new ICAL.Component('vevent'));
    event.uid = hash(operation) + '@varin';
    event.component.updatePropertyWithValue('sequence', 0);
    patchEvent(event, changes, true);
    component.addSubcomponent(event.component);
    const url = this.#eventUrl(calendar, calendar.replace(/\/?$/, '/') + encodeURIComponent(event.uid) + '.ics');
    const { response } = await this.request(url, 'PUT', signal, component.toString(), {
      'Content-Type': 'text/calendar; charset=utf-8', 'If-None-Match': '*',
    });
    return { calendar, event: url, uid: event.uid, etag: response.headers.get('etag') };
  }

  async edit(value: unknown, changes: Record<string, unknown> | undefined, signal: AbortSignal): Promise<JsonObject> {
    const ref = record(value), calendar = string(ref.calendar, 'Calendar');
    const url = this.#eventUrl(calendar, string(ref.event, 'Event resource'));
    const etag = string(ref.etag, 'Original event version');
    if (!/^(?:W\/)?"[^"\r\n]+"$/.test(etag)) throw new Error('Choose an exact event version from caldav_events.');
    if (!changes) {
      await this.request(url, 'DELETE', signal, undefined, { 'If-Match': etag });
      return { calendar, event: url, deleted: true };
    }
    const { response } = await this.request(url, 'GET', signal);
    if (response.headers.get('etag') !== etag) throw new DavError(412);
    const original = properties(await response.text());
    const master = original.getAllSubcomponents('vevent').find(component => !component.hasProperty('recurrence-id'));
    if (!master) throw new Error('Choose a calendar resource with an editable event or series.');
    const event = new ICAL.Event(master);
    patchEvent(event, changes);
    master.updatePropertyWithValue('sequence', Number(master.getFirstPropertyValue('sequence') ?? 0) + 1);
    const updated = await this.request(url, 'PUT', signal, original.toString(), {
      'Content-Type': 'text/calendar; charset=utf-8', 'If-Match': etag,
    });
    return { calendar, event: url, uid: event.uid, etag: updated.response.headers.get('etag') };
  }

  async watch(initial: string | null, owner: EventSink, signal: AbortSignal) {
    const calendar = string(this.config.calendar, 'Calendar selected for the watch');
    let cursor = initial;
    const reset = async () => {
      const fromMs = Date.now();
      const row = (await this.props(calendar, '<D:sync-token/>', signal))[0];
      const next = string(row?.properties['sync-token'], 'CalDAV sync token');
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: next, coverage: { kind: 'from', fromMs }, events: [] })).cursor;
    };
    if (!cursor) await reset();
    while (!signal.aborted) {
      const requestToken = string(cursor, 'CalDAV sync token');
      const body = document('D:sync-collection', '<D:sync-token>' + escapeXml(requestToken) +
        '</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop>');
      let page;
      try { page = await this.report(calendar, 'REPORT', body, signal, '1'); }
      catch (error) {
        if (!(error instanceof DavError) || !error.invalidToken) throw error;
        await reset();
        continue;
      }
      const next = string(page.syncToken, 'Next CalDAV sync token');
      for (const row of page.entries) {
        if (row.url === this.url(calendar)) continue;
        const url = this.#eventUrl(calendar, row.url);
        const event = await this.#changed(calendar, url, row.status, next, signal);
        if (event) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [event] })).cursor;
      }
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: next, events: [] })).cursor;
      if (!page.entries.some(item => /\s507\b/.test(item.status))) await delay(30_000, undefined, { signal });
      else if (next === requestToken) throw new Error('The CalDAV server did not advance its truncated sync report.');
    }
  }

  async #changed(calendar: string, url: string, status: string, token: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    const objectId = hash(url);
    if (/\s404\b/.test(status)) {
      const attributes = { calendar, change: 'deleted' };
      return { eventId: hash(url + '\n' + token + '\ndeleted'), objectId, occurredAtMs: 0, attributes,
        content: { data: { ...attributes, event: url }, parts: [{ kind: 'text', text: 'Calendar event deleted.' }] } };
    }
    const viewed = await this.request(url, 'GET', signal).catch(error => {
      // A deletion after this sync page will be reported by the next one.
      if (error instanceof DavError && error.status === 404) return null;
      throw error;
    });
    if (!viewed) return;
    const source = await viewed.response.text();
    const etag = viewed.response.headers.get('etag') ?? '';
    const events = calendarItems(source, calendar, url, etag);
    if (!events.length) return;
    const last = properties(source).getFirstSubcomponent('vevent');
    const modified = last?.getFirstPropertyValue('last-modified') ?? last?.getFirstPropertyValue('dtstamp');
    const attributes = { calendar, change: 'upsert' };
    return { eventId: hash(url + '\n' + (etag || source)), objectId, occurredAtMs: modified instanceof ICAL.Time ? modified.toJSDate().getTime() : 0,
      attributes, content: { data: { ...attributes, event: url, events }, parts: [{ kind: 'text', text: 'Calendar event changed: ' + events[0]!.title }] } };
  }
}
