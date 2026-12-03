import { setTimeout as delay } from 'node:timers/promises';
import type { VarinIncomingEvent, VarinToolEffectReport } from '@varin/extension-sdk';
import type { EventSink } from '../../../shared/event-source.js';
import { ConnectedHttp, HttpFailure, digest, objects } from '../../../shared/connected-http.js';
import { fields, providerTime } from '../../../shared/provider-network.js';
import { string } from '../../../shared/host.js';
import type { WriteReceipts } from '../../../shared/write-receipts.js';

export type Config = { token: string; projectId: string };
const encode = encodeURIComponent;
const taskLink = (id: string) => 'https://app.todoist.com/app/task/' + encode(id);
const itemsCheckpoint = 'todoist-items-checkpoint';
const itemsResource = JSON.stringify(['items']);
function commandId(operation: string, role: string) {
  const value = digest([operation, role]);
  return [value.slice(0, 8), value.slice(8, 12), '4' + value.slice(13, 16), '8' + value.slice(17, 20), value.slice(20, 32)].join('-');
}

function task(raw: Record<string, unknown>) {
  const id = string(raw.id, 'Todoist task ID');
  const due = fields(raw.due);
  const projectId = typeof raw.project_id === 'string' ? raw.project_id : null;
  const title = typeof raw.content === 'string' ? raw.content : '';
  return { id, projectId, title, description: typeof raw.description === 'string' ? raw.description : '',
    due: typeof due.datetime === 'string' ? due.datetime : typeof due.date === 'string' ? due.date : null,
    recurring: due.is_recurring === true, priority: typeof raw.priority === 'number' ? raw.priority : null,
    url: taskLink(id), completed: raw.checked === true || raw.is_completed === true };
}

function taskRevision(raw: Record<string, unknown>) {
  // Bind to the provider revision and the state our watch exposes. Two edits to
  // the same task, even at the same timestamp, must not share a receipt.
  return digest([task(raw), raw.added_at ?? null, raw.updated_at ?? null, raw.completed_at ?? null, raw.is_deleted === true]);
}

function confirmsChange(type: string, args: Record<string, unknown>, raw: Record<string, unknown>, before?: ReturnType<typeof task>) {
  if (!providerTime(raw.updated_at) || raw.is_deleted === true) return false;
  if (before) {
    const after = task(raw);
    if (args.content === undefined && before.title !== after.title
      || args.description === undefined && before.description !== after.description
      || args.priority === undefined && before.priority !== after.priority
      || args.due === undefined && before.due !== after.due
      || type !== 'item_close' && before.completed !== after.completed) return false;
  }
  if (type === 'item_close') return raw.checked === true && !!providerTime(raw.completed_at);
  return type === 'item_update' && Object.entries(args).every(([key, value]) => {
    if (key !== 'due') return raw[key] === value;
    const due = fields(raw.due);
    return Object.entries(fields(value)).every(([part, expected]) => due[part] === expected);
  });
}

export function changes(input: Record<string, unknown>) {
  return { ...(typeof input.title === 'string' && { content: string(input.title, 'Title') }),
    ...(typeof input.description === 'string' && { description: input.description }),
    ...(typeof input.priority === 'number' && { priority: input.priority }),
    ...(typeof input.due === 'string' && { due: /^\d{4}-\d{2}-\d{2}$/.test(input.due) ? { date: input.due } : { string: input.due } }),
  };
}

export class Todoist {
  constructor(readonly config: Config, readonly http = new ConnectedHttp('Todoist', 'https://api.todoist.com/api/v1/', config.token),
    readonly receipts?: WriteReceipts) {}

  async sync(signal: AbortSignal, data: Record<string, string>) {
    return this.http.json('sync', signal, { method: 'POST', body: new URLSearchParams(data) });
  }

  async identity(signal: AbortSignal) {
    const value = await this.sync(signal, { sync_token: '*', resource_types: JSON.stringify(['user']) });
    return string(fields(value.user).id, 'Todoist account ID');
  }

  async project(signal: AbortSignal) {
    const row = await this.http.json('projects/' + encode(this.config.projectId), signal);
    return { id: string(row.id, 'Todoist project ID'), name: string(row.name, 'Project name'),
      url: typeof row.url === 'string' ? row.url : 'https://app.todoist.com/app/project/' + encode(this.config.projectId) };
  }

  async list(cursor: string | undefined, signal: AbortSignal) {
    const query = new URLSearchParams({ project_id: this.config.projectId, ...(cursor && { cursor }) });
    const page = await this.http.json('tasks?' + query, signal);
    return { tasks: objects(page.results).map(task), nextCursor: typeof page.next_cursor === 'string' ? page.next_cursor : null };
  }

  async get(id: string, signal: AbortSignal) {
    const selected = task(await this.http.json('tasks/' + encode(id), signal));
    if (selected.projectId !== this.config.projectId) throw new Error('Choose a task in the connected Todoist project.');
    return selected;
  }

  async comments(id: string, signal: AbortSignal) {
    const selected = await this.get(id, signal), comments = [];
    let cursor: string | undefined;
    do {
      const page = await this.http.json('comments?' + new URLSearchParams({ task_id: id, ...(cursor && { cursor }) }), signal);
      comments.push(...objects(page.results).map(row => ({ id: string(row.id, 'Todoist comment ID'),
        text: typeof row.content === 'string' ? row.content : '', postedAt: typeof row.posted_at === 'string' ? row.posted_at : null })));
      cursor = typeof page.next_cursor === 'string' && page.next_cursor ? page.next_cursor : undefined;
    } while (cursor);
    return { ...selected, comments };
  }

  async command(type: string, args: Record<string, unknown>, operation: string, creates: boolean, signal: AbortSignal,
    before?: ReturnType<typeof task>): Promise<VarinToolEffectReport> {
    const tracking = type === 'item_update' || type === 'item_close';
    const write = () => this.#runCommand(type, args, operation, creates, signal, tracking, before);
    return tracking && this.receipts && typeof args.id === 'string' ? this.receipts.during(args.id, write) : write();
  }

  async #runCommand(type: string, args: Record<string, unknown>, operation: string, creates: boolean, signal: AbortSignal,
    tracking: boolean, before?: ReturnType<typeof task>): Promise<VarinToolEffectReport> {
    const uuid = commandId(operation, 'command'), tempId = creates ? commandId(operation, 'temp') : undefined;
    const observed = tracking ? await this.receipts?.find(itemsCheckpoint) : undefined;
    const checkpoint = typeof observed?.token === 'string' ? observed.token : undefined;
    let result;
    try {
      result = await this.sync(signal, { commands: JSON.stringify([{ type, uuid, ...(tempId && { temp_id: tempId }), args }]),
        ...(checkpoint && { sync_token: checkpoint, resource_types: itemsResource }) });
    } catch (error) {
      if (error instanceof HttpFailure && error.rejected) return { status: 'rejected', data: { message: error.message } };
      return { status: 'unknown', data: { message: 'Todoist did not confirm the change. Read the project or task before trying again.' } };
    }
    const receipt = fields(result.sync_status)[uuid];
    if (receipt === undefined) return { status: 'unknown', data: { message: 'Todoist did not return a command receipt.' } };
    if (receipt !== 'ok') {
      const error = fields(receipt).error_code;
      return { status: 'rejected', data: { message: 'Todoist declined the requested change.', ...(typeof error === 'number' && { code: error }) } };
    }
    const id = tempId ? fields(result.temp_id_mapping)[tempId] : args.id;
    const taskId = type === 'note_add' ? args.item_id : id;
    const confirmed = tracking && checkpoint && result.full_sync !== true
      ? objects(result.items).find(item => item.id === taskId && item.project_id === this.config.projectId && confirmsChange(type, args, item, before))
      : undefined;
    let receiptStored: boolean | undefined;
    if (confirmed && this.receipts) {
      try { await this.receipts.save(taskRevision(confirmed), { operationId: operation, commandId: uuid }); receiptStored = true; }
      catch { receiptStored = false; }
    }
    return { status: 'applied', data: { ...(typeof id === 'string' && { id }),
      ...(typeof taskId === 'string' && { taskId, url: taskLink(taskId) }),
      ...(receiptStored !== undefined && { receiptStored }) } };
  }

  async watch(initial: string | null, connectionId: string, owner: EventSink, signal: AbortSignal) {
    let cursor = initial, ready = false, observedToken: string | undefined;
    while (!signal.aborted) {
      const fromMs = Date.now();
      let page;
      try { page = await this.sync(signal, { sync_token: cursor ?? '*', resource_types: itemsResource }); }
      catch (error) {
        if (!(error instanceof HttpFailure) || !error.retryAt) throw error;
        await delay(Math.max(0, error.retryAt - Date.now()), undefined, { signal });
        continue;
      }
      const next = string(page.sync_token, 'Todoist sync token');
      const baseline = !cursor || page.full_sync === true;
      const events: VarinIncomingEvent[] = [];
      if (!baseline) for (const item of objects(page.items)) {
        const event = this.#event(item, connectionId);
        if (!event) continue;
        const receipt = await this.receipts?.find(event.eventId, event.objectId);
        if (typeof receipt?.operationId === 'string') event.echoOf = { operationId: receipt.operationId };
        events.push(event);
      }
      if (!ready || next !== cursor || baseline || events.length) {
        cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: next, events,
          ...(baseline && { coverage: { kind: 'from' as const, fromMs } }) })).cursor;
        if (!ready || next !== observedToken) await this.receipts?.save(itemsCheckpoint, { token: next });
        observedToken = next;
        ready = true;
      }
      await delay(30_000, undefined, { signal });
    }
  }

  #event(raw: Record<string, unknown>, connectionId: string): VarinIncomingEvent | undefined {
    if (raw.project_id !== this.config.projectId) return;
    const value = task(raw), completed = value.completed;
    const change = raw.is_deleted === true ? 'removed' : completed ? 'completed' : 'upsert';
    const updated = providerTime(completed ? raw.completed_at ?? raw.updated_at : raw.updated_at);
    const attributes = { projectId: this.config.projectId, change };
    return { eventId: taskRevision(raw), objectId: value.id, occurredAtMs: updated, attributes,
      content: { data: { ...attributes, connectionId, task: value, replyTarget: { taskId: value.id } },
        parts: [{ kind: 'text', text: value.title ? [value.title, value.description].filter(Boolean).join('\n\n') : 'A Todoist task changed.' }] } };
  }
}
