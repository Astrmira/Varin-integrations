import { createHash } from 'node:crypto';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, string } from '../../../shared/host.js';
import { ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import type { BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { apiJson, collectFiles, eventFile, fields, providerTime } from '../../../shared/provider-network.js';

type Config = { base: string; token: string };
const api = '/_matrix/client/v3';

export class MatrixClient implements BotClient {
  constructor(private readonly config: Config, private readonly fetcher: typeof fetch = fetch) {}

  async #request(path: string, signal: AbortSignal, options: RequestInit = {}) {
    const headers = new Headers(options.headers);
    headers.set('Authorization', 'Bearer ' + this.config.token);
    return this.fetcher(this.config.base + path, { ...options, headers, redirect: 'error', signal });
  }

  async #api(path: string, signal: AbortSignal, options?: RequestInit) { return apiJson('Matrix', await this.#request(path, signal, options)); }
  async verify(signal: AbortSignal) { return string((await this.#api(api + '/account/whoami', signal)).user_id, 'Matrix user ID'); }

  async incoming(event: Record<string, unknown>, chatId: string, self: string, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    if (event.type !== 'm.room.message' || !event.sender || event.sender === self) return;
    const body = fields(event.content), relation = fields(body['m.relates_to']);
    if (relation.rel_type === 'm.replace' || relation.rel_type === 'm.annotation') return;
    const senderId = string(event.sender, 'Matrix sender'), messageId = string(event.event_id, 'Matrix event');
    const threadId = relation.rel_type === 'm.thread' && typeof relation.event_id === 'string' ? relation.event_id : undefined;
    const attributes = { chatId, senderId, chatType: 'room', ...(threadId && { threadId }) };
    const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
    if (typeof body.body === 'string' && body.body) parts.push({ kind: 'text', text: body.body });
    if (typeof body.url === 'string' && ['m.file', 'm.image', 'm.audio', 'm.video'].includes(String(body.msgtype))) {
      const uri = body.url;
      await collectFiles(files, parts, typeof body.filename === 'string' ? body.filename : 'Matrix file', async () => {
        const match = /^mxc:\/\/([^/?#]+)\/([^/?#]+)$/.exec(uri);
        if (!match) throw new ProviderFailure('Matrix returned an invalid media object.', 422);
        const path = `/_matrix/client/v1/media/download/${encodeURIComponent(match[1]!)}/${encodeURIComponent(match[2]!)}`;
        const response = await this.#request(path, signal);
        if (!response.ok) throw new ProviderFailure('The Matrix homeserver could not provide this original.', response.status);
        return eventFile(messageId, body.filename ?? body.body, fields(body.info).mimetype ?? response.headers.get('content-type'),
          Buffer.from(await response.arrayBuffer()), 'matrix-file');
      });
    }
    if (!parts.length && !files.length) return;
    return { eventId: messageId, objectId: threadId ? `${chatId}:${threadId}` : chatId, senderId, occurredAtMs: providerTime(event.origin_server_ts), attributes,
      content: { data: { ...attributes, connectionId, messageId, replyTarget: { chatId, messageId, ...(threadId && { threadId }) } }, parts },
      ...(files.length && { files }) };
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    const self = await this.verify(signal);
    let cursor = request.cursor, ready = false;
    const baseFilter = { presence: { types: [] }, account_data: { types: [] }, room: {
      account_data: { types: [] }, ephemeral: { types: [] }, state: { types: [] }, timeline: { types: ['m.room.message'] },
    } };
    while (!signal.aborted) {
      const filter = cursor ? baseFilter : { ...baseFilter, room: { ...baseFilter.room, timeline: { ...baseFilter.room.timeline, limit: 1 } } };
      const query = new URLSearchParams({ timeout: cursor ? '30000' : '0', filter: JSON.stringify(filter) });
      if (cursor) query.set('since', cursor);
      const snapshot = await this.#api(`${api}/sync?${query}`, signal);
      const next = string(snapshot.next_batch, 'Matrix sync cursor');
      const rooms = Object.entries(fields(fields(snapshot.rooms).join));
      let limited = false;
      if (cursor) for (const [id, raw] of rooms) {
        const timeline = fields(fields(raw).timeline);
        limited ||= timeline.limited === true;
        for (const event of Array.isArray(timeline.events) ? timeline.events.map(fields) : []) {
          const message = await this.incoming(event, id, self, request.connectionId, signal);
          if (message) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [message] })).cursor;
        }
      }
      if (!ready || next !== cursor || limited) {
        const coverage = !cursor || limited ? { kind: 'from' as const, fromMs: Date.now() } : undefined;
        cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: next, ...(coverage && { coverage }), events: [] })).cursor;
        ready = true;
      }
    }
  }

  async outbound(raw: unknown) {
    const target = record(raw), chatId = string(target.chatId, 'Matrix room');
    const reply = typeof target.messageId === 'string' ? { 'm.in_reply_to': { event_id: target.messageId } } : {};
    const relation = typeof target.threadId === 'string' && target.threadId
      ? { rel_type: 'm.thread', event_id: target.threadId, is_falling_back: !target.messageId, ...reply } : reply;
    return {
      prepare: async (part: Message, signal: AbortSignal): Promise<Record<string, unknown>> => {
        if ('text' in part) return { msgtype: 'm.text', body: part.text };
        const media = await this.#api(`/_matrix/media/v3/upload?${new URLSearchParams({ filename: part.filename })}`, signal, {
          method: 'POST', headers: { 'Content-Type': part.mimeType }, body: new Uint8Array(part.bytes),
        });
        return { msgtype: 'm.file', body: part.filename, filename: part.filename, url: string(media.content_uri, 'Matrix media object'),
          info: { size: part.bytes.length, mimetype: part.mimeType } };
      },
      send: async (part: Record<string, unknown>, operation: string, index: number, signal: AbortSignal) => {
        const txn = createHash('sha256').update(JSON.stringify([operation, index])).digest('hex');
        const result = await this.#api(`${api}/rooms/${encodeURIComponent(chatId)}/send/m.room.message/${txn}`, signal,
          { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...part, ...(Object.keys(relation).length && { 'm.relates_to': relation }) }) });
        return string(result.event_id, 'Matrix event receipt');
      },
    };
  }
}
