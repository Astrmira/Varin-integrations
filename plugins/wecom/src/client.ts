import { createDecipheriv, createHash, randomUUID } from 'node:crypto';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, string } from '../../../shared/host.js';
import { ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import type { AppConnection, BotClient, EventSink } from '../../../shared/enterprise-host.js';
import { attachmentUrl, collectFiles, downloadFile, eventFile, fields, providerTime, withSocket, type SocketSession } from '../../../shared/provider-network.js';

const gateway = new URL('wss://openws.work.weixin.qq.com');
const active = new Map<string, Promise<WeComLink>>();
const displaced = new Set<string>();
const busy = () => new ProviderFailure('WeCom disconnected this Host because another receiver connected. Stop that receiver and check this connection again.', 409);

type Pending = (frame: Record<string, unknown>) => void;
class WeComLink {
  readonly pending = new Map<string, Pending>();
  constructor(readonly session: SocketSession) {}

  accept(frame: Record<string, unknown>) {
    const id = fields(frame.headers).req_id;
    if (typeof id === 'string') this.pending.get(id)?.(frame);
  }

  async request(cmd: string, body: Record<string, unknown>, signal: AbortSignal, id = `${cmd}_${randomUUID()}`) {
    const deadline = AbortSignal.any([signal, this.session.signal, AbortSignal.timeout(15_000)]);
    deadline.throwIfAborted();
    const answer = Promise.withResolvers<Record<string, unknown>>();
    const abort = () => answer.reject(new Error('WeCom did not return a receipt.'));
    deadline.addEventListener('abort', abort, { once: true });
    this.pending.set(id, answer.resolve);
    try {
      this.session.send({ cmd, headers: { req_id: id }, body });
      const frame = await answer.promise;
      if (frame.errcode !== 0) {
        if (typeof frame.errcode !== 'number') throw new Error('WeCom did not return a valid receipt.');
        throw new ProviderFailure('WeCom declined this request. Check the bot configuration, destination, and permissions.',
          200, frame.errcode, true);
      }
      return { id, body: fields(frame.body) };
    } finally {
      deadline.removeEventListener('abort', abort);
      this.pending.delete(id);
    }
  }

  async prepare(part: Message, signal: AbortSignal) {
    if ('text' in part) return { msgtype: 'markdown', markdown: { content: part.text } };
    const size = 512 * 1024, chunks = Math.ceil(part.bytes.length / size);
    if (chunks > 100) throw new ProviderFailure('WeCom allows a maximum of 100 upload slices of 512 KiB. The file is still in Varin.', 413);
    const started = await this.request('aibot_upload_media_init', { type: 'file', filename: part.filename, total_size: part.bytes.length,
      total_chunks: chunks, md5: createHash('md5').update(part.bytes).digest('hex') }, signal);
    const uploadId = string(started.body.upload_id, 'WeCom upload ID');
    for (let index = 0; index < chunks; index++) {
      const data = part.bytes.subarray(index * size, (index + 1) * size).toString('base64');
      await this.request('aibot_upload_media_chunk', { upload_id: uploadId, chunk_index: index, base64_data: data }, signal);
    }
    const result = await this.request('aibot_upload_media_finish', { upload_id: uploadId }, signal);
    return { msgtype: 'file', file: { media_id: string(result.body.media_id, 'WeCom media ID') } };
  }
}

export function decryptWeCom(bytes: Buffer, encoded: string) {
  try {
    const key = Buffer.from(encoded, 'base64'), cipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    const value = Buffer.concat([cipher.update(bytes), cipher.final()]);
    const padding = value.at(-1) ?? 0;
    if (padding < 1 || padding > 32 || padding > value.length || value.subarray(value.length - padding).some(byte => byte !== padding)) throw new Error();
    return value.subarray(0, value.length - padding);
  } catch {
    throw new ProviderFailure('WeCom returned an unreadable encrypted attachment.', 422);
  }
}

export async function wecomEvent(raw: Record<string, unknown>, appId: string, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
  if (raw.aibotid !== appId || raw.chattype !== 'single' && raw.chattype !== 'group') return;
  const senderId = string(record(raw.from).userid, 'WeCom sender');
  const chatId = raw.chattype === 'group' ? string(raw.chatid, 'WeCom chat') : senderId;
  const id = string(raw.msgid, 'WeCom message'), occurredAtMs = providerTime(raw.create_time);
  const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
  const mixed = fields(raw.mixed).msg_item;
  const items = raw.msgtype === 'mixed' && Array.isArray(mixed) ? mixed.map(fields) : [raw];
  for (const [index, item] of items.entries()) {
    const kind = item.msgtype;
    if (typeof kind !== 'string') continue;
    const data = fields(item[kind]);
    if (kind === 'text' || kind === 'voice') {
      if (typeof data.content === 'string' && data.content) parts.push({ kind: 'text', text: data.content });
    }
    if (!['image', 'video', 'file'].includes(kind) && (kind !== 'voice' || typeof data.url !== 'string')) continue;
    await collectFiles(files, parts, kind, async () => {
      const url = attachmentUrl(data.url, 'WeCom', ['weixin.qq.com', 'wecom.work', 'qpic.cn', 'qq.com']);
      const asset = await downloadFile('WeCom', url, signal);
      const bytes = typeof data.aeskey === 'string' && data.aeskey ? decryptWeCom(asset.bytes, data.aeskey) : asset.bytes;
      return eventFile(String(index), data.filename ?? asset.filename, data.mime_type ?? asset.mime, bytes, `wecom-${kind}.bin`);
    });
  }
  if (!parts.length && !files.length) return;
  const attributes = { chatId, senderId, chatType: raw.chattype };
  return { eventId: id, objectId: `${raw.chattype}:${chatId}`, senderId, occurredAtMs, attributes,
    content: { data: { ...attributes, connectionId, messageId: id, ...(occurredAtMs === 0 && { providerTimeUnknown: true }), replyTarget: { chatId } }, parts },
    ...(files.length && { files }) };
}

export class WeComClient implements BotClient {
  constructor(readonly app: AppConnection) {}
  get identity() { return createHash('sha256').update(JSON.stringify([this.app.appId, this.app.secret])).digest('hex'); }

  async #connect(signal: AbortSignal, ready: (link: WeComLink) => Promise<void>, message?: (body: Record<string, unknown>, signal: AbortSignal) => Promise<void>) {
    let link: WeComLink, heartbeat: ReturnType<typeof setInterval> | undefined;
    let processing = Promise.resolve(), authenticating = Promise.resolve();
    try {
      await withSocket(gateway, signal, (frame, session) => {
        if (frame.cmd === 'aibot_msg_callback' && message) {
          processing = processing.then(async () => { await authenticating; session.signal.throwIfAborted(); await message(record(frame.body), session.signal); })
            .catch(error => session.close(error));
        } else if (frame.cmd === 'aibot_event_callback' && fields(fields(frame.body).event).eventtype === 'disconnected_event') {
          displaced.add(this.identity);
          session.close(busy());
        } else link.accept(frame);
      }, session => {
        link = new WeComLink(session);
        authenticating = (async () => {
          await link.request('aibot_subscribe', { bot_id: this.app.appId, secret: this.app.secret }, session.signal);
          heartbeat = setInterval(() => {
            void link.request('ping', {}, session.signal).catch(error => session.close(error));
          }, 30_000);
          await ready(link);
        })().catch(error => session.close(error));
      });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      await Promise.allSettled([authenticating, processing]);
    }
  }

  async verify(signal: AbortSignal) {
    const ongoing = active.get(this.identity);
    if (ongoing) { (await ongoing).session.signal.throwIfAborted(); return; }
    displaced.delete(this.identity);
    await this.#connect(signal, async link => link.session.close());
  }

  async receive(request: VarinEventReceiveRequest, receiver: EventSink, signal: AbortSignal) {
    const id = this.identity;
    if (displaced.has(id) || active.has(id)) throw busy();
    const ready = Promise.withResolvers<WeComLink>();
    void ready.promise.catch(() => {});
    active.set(id, ready.promise);
    let cursor = request.cursor;
    try {
      await this.#connect(signal, async link => {
        cursor = (await receiver.submit({ expectedCursor: cursor, nextCursor: cursor, events: [], coverage: { kind: 'from', fromMs: Date.now() } })).cursor;
        ready.resolve(link);
      }, async (raw, activeSignal) => {
        const event = await wecomEvent(raw, this.app.appId, request.connectionId, activeSignal);
        if (event) cursor = (await receiver.submit({ expectedCursor: cursor, nextCursor: event.eventId, events: [event] })).cursor;
      });
    } finally {
      ready.reject(new Error('The WeCom receiver stopped.'));
      active.delete(id);
    }
  }

  async outbound(target: unknown) {
    const chatId = string(record(target).chatId, 'WeCom destination');
    const ongoing = active.get(this.identity);
    if (!ongoing) throw new ProviderFailure('Start a WeCom messages watch on this Host before sending. WeCom uses that connection for replies.', 409);
    const link = await ongoing;
    return {
      prepare: (part: Message, signal: AbortSignal) => link.prepare(part, signal),
      send: async (part: Record<string, unknown>, operation: string, index: number, signal: AbortSignal) => {
        const id = 'aibot_send_msg_' + createHash('sha256').update(JSON.stringify([operation, index])).digest('hex').slice(0, 24);
        const receipt = await link.request('aibot_send_msg', { chatid: chatId, ...part }, signal, id);
        return typeof receipt.body.msgid === 'string' ? receipt.body.msgid : receipt.id;
      },
    };
  }
}
