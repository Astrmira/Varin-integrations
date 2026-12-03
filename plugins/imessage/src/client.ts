import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import type { BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { record, string } from '../../../shared/host.js';
import { ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import { apiJson, collectFiles, downloadFile, eventFile, fields, jsonBody, providerTime } from '../../../shared/provider-network.js';

type Config = { base: string; password: string };
type Cut = { time: number; ids: string[] };

export class IMessageClient implements BotClient {
  constructor(private readonly config: Config, private readonly fetcher: typeof fetch = fetch) {}

  #url(path: string) {
    const url = new URL(this.config.base + '/api/v1' + path);
    url.searchParams.set('guid', this.config.password);
    return url;
  }

  async #api(path: string, signal: AbortSignal, body: Record<string, unknown> | FormData) {
    const request: RequestInit = body instanceof FormData ? { method: 'POST', redirect: 'error', body } : jsonBody(body);
    const result = await apiJson('BlueBubbles', await this.fetcher(this.#url(path), { ...request, signal }));
    if (typeof result.status === 'number' && result.status >= 400) throw new ProviderFailure('BlueBubbles rejected the request.', result.status);
    return result;
  }

  async verify(signal: AbortSignal) {
    const result = await this.#api('/message/query', signal, { limit: 1 });
    if (!Array.isArray(result.data)) throw new Error('BlueBubbles did not return a message list.');
  }

  async incoming(raw: Record<string, unknown>, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    if (raw.isFromMe || raw.associatedMessageGuid) return;
    const chat = (Array.isArray(raw.chats) ? raw.chats.map(fields) : []).find(row => typeof row.guid === 'string' && row.guid.startsWith('iMessage;'));
    if (!chat || !fields(raw.handle).address) return;
    const chatId = string(chat.guid, 'iMessage chat'), senderId = string(fields(raw.handle).address, 'iMessage sender'), messageId = string(raw.guid, 'iMessage message');
    const chatType = chatId.startsWith('iMessage;+;') ? 'group' : 'direct', attributes = { chatId, senderId, chatType };
    const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
    if (typeof raw.text === 'string' && raw.text.replace(/\uFFFC/g, '').trim()) parts.push({ kind: 'text', text: raw.text.replace(/\uFFFC/g, '') });
    for (const file of Array.isArray(raw.attachments) ? raw.attachments.map(fields) : []) {
      const id = string(file.guid, 'iMessage attachment');
      if (files.some(item => item.fileId === id)) continue;
      await collectFiles(files, parts, typeof file.transferName === 'string' ? file.transferName : 'iMessage attachment', async () => {
        const asset = await downloadFile('BlueBubbles', this.#url(`/attachment/${encodeURIComponent(id)}/download`), signal, this.fetcher);
        return eventFile(id, file.transferName ?? asset.filename, file.mimeType ?? asset.mime, asset.bytes, 'imessage-file');
      });
    }
    if (!parts.length && !files.length) return;
    return { eventId: messageId, objectId: chatId, senderId, occurredAtMs: providerTime(raw.dateCreated), attributes,
      content: { data: { ...attributes, connectionId, messageId, replyTarget: { chatId } }, parts }, ...(files.length && { files }) };
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    let cursor = request.cursor;
    let cut = cursor ? JSON.parse(cursor) as Cut : { time: Date.now(), ids: [] };
    if (!cursor) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(cut),
      coverage: { kind: 'from', fromMs: cut.time }, events: [] })).cursor;
    const size = 100;
    while (!signal.aborted) {
      const after = Math.max(0, cut.time - 1), before = Date.now();
      let offset = 0;
      for (;;) {
        const result = await this.#api('/message/query', signal, { sort: 'ASC', after, before, offset, limit: size, with: ['chat', 'attachment'] });
        if (!Array.isArray(result.data)) throw new Error('BlueBubbles did not return a message list.');
        for (const item of result.data.map(record)) {
          const occurredAt = providerTime(item.dateCreated), id = string(item.guid, 'BlueBubbles message ID');
          if (occurredAt < cut.time || occurredAt === cut.time && cut.ids.includes(id)) continue;
          const next: Cut = { time: occurredAt, ids: occurredAt === cut.time ? [...cut.ids, id] : [id] };
          const event = await this.incoming(item, request.connectionId, signal);
          cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(next), events: event ? [event] : [] })).cursor;
          cut = next;
        }
        if (result.data.length < size) break;
        offset += result.data.length;
      }
      if (!signal.aborted) await delay(15_000, undefined, { signal });
    }
  }

  async outbound(raw: unknown) {
    const chatGuid = string(record(raw).chatId, 'iMessage conversation');
    if (!chatGuid.startsWith('iMessage;')) throw new ProviderFailure('Select an existing iMessage conversation.', 422);
    return {
      prepare: async (part: Message): Promise<Record<string, unknown>> => 'text' in part ? { message: part.text }
        : { file: new Blob([new Uint8Array(part.bytes)], { type: part.mimeType }), fileName: part.filename },
      send: async (part: Record<string, unknown>, operation: string, index: number, signal: AbortSignal) => {
        const tempGuid = 'varin-' + createHash('sha256').update(JSON.stringify([operation, index])).digest('hex');
        const args = { tempGuid, chatGuid, method: 'apple-script' };
        let result;
        if (part.file instanceof Blob) {
          const form = new FormData(), name = string(part.fileName, 'iMessage filename');
          for (const [key, value] of Object.entries(args)) form.set(key, value);
          form.set('name', name);
          form.set('attachment', part.file, name);
          result = await this.#api('/message/attachment', signal, form);
        } else result = await this.#api('/message/text', signal, { ...args, message: part.message });
        const receipt = fields(result.data);
        if (typeof receipt.error === 'number' && receipt.error !== 0) throw new ProviderFailure('Messages reports that delivery failed.', 200, receipt.error, true);
        return string(receipt.guid, 'iMessage receipt');
      },
    };
  }
}
