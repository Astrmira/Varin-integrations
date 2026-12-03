import { createHash } from 'node:crypto';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, safeFilename, string } from '../../../shared/host.js';
import { prepareDispatch, ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import { tokenExpiresAt } from '../../../shared/provider-error.js';
import type { AppConnection, BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { apiJson, attachmentUrl, collectFiles, downloadFile, eventFile, fields, jsonBody, providerTime, SocketClosed, trustedUrl, withSocket } from '../../../shared/provider-network.js';

const api = 'https://api.sgroup.qq.com';
const gatewayDomains = ['qq.com'];
const mediaDomains = ['qq.com', 'qq.com.cn', 'qpic.cn', 'gtimg.cn', 'myqcloud.com', 'qqbot.cn'];
const chunkThreshold = 20 * 1024 * 1024;
const md5 = (bytes: Buffer) => createHash('md5').update(bytes).digest('hex');
type Checkpoint = { sessionId: string; sequence: number };

function sequence(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function checkpoint(cursor: string | null): Checkpoint | undefined {
  const saved = cursor ? fields(JSON.parse(cursor)) : {};
  return typeof saved.sessionId === 'string' && saved.sessionId && sequence(saved.sequence) ? { sessionId: saved.sessionId, sequence: saved.sequence } : undefined;
}

export async function qqEvent(type: unknown, body: Record<string, unknown>, connectionId: string, fetcher: typeof fetch,
  signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
  const author = fields(body.author);
  if (author.bot === true) return;
  const chatType = type === 'C2C_MESSAGE_CREATE' ? 'direct'
    : type === 'GROUP_AT_MESSAGE_CREATE' || type === 'GROUP_MESSAGE_CREATE' ? 'group' : type === 'AT_MESSAGE_CREATE' ? 'channel' : null;
  if (!chatType) return;
  const senderId = string(chatType === 'direct' ? author.user_openid : chatType === 'group' ? author.member_openid : author.id, 'QQ sender');
  const chatId = chatType === 'direct' ? senderId : string(chatType === 'group' ? body.group_openid : body.channel_id, 'QQ conversation');
  const messageId = string(body.id, 'QQ message'), occurredAtMs = providerTime(body.timestamp);
  const attributes = { chatId, senderId, chatType };
  const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
  const items = [body, ...(Array.isArray(body.msg_elements) ? body.msg_elements.map(fields) : [])];
  const seenText = new Set<string>(), seenAssets = new Set<string>();
  for (const item of items) {
    if (typeof item.content === 'string' && item.content.trim() && !seenText.has(item.content)) {
      seenText.add(item.content);
      parts.push({ kind: 'text', text: item.content });
    }
    for (const attachment of Array.isArray(item.attachments) ? item.attachments.map(fields) : []) {
      if (typeof attachment.asr_refer_text === 'string' && attachment.asr_refer_text && !seenText.has(attachment.asr_refer_text)) {
        seenText.add(attachment.asr_refer_text);
        parts.push({ kind: 'text', text: attachment.asr_refer_text });
      }
      if (typeof attachment.url !== 'string' || seenAssets.has(attachment.url)) continue;
      const remote = attachment.url;
      seenAssets.add(remote);
      const name = safeFilename(attachment.filename, 'qq-attachment');
      await collectFiles(files, parts, name, async () => {
        const url = attachmentUrl(remote, 'QQ Bot', mediaDomains);
        const original = await downloadFile('QQ Bot', url, signal, fetcher);
        const declared = typeof attachment.content_type === 'string' && attachment.content_type.includes('/') ? attachment.content_type : original.mime;
        return eventFile(String(seenAssets.size), attachment.filename ?? original.filename, declared, original.bytes, name);
      });
    }
  }
  if (!parts.length && !files.length) return;
  return { eventId: messageId, objectId: `${chatType}:${chatId}`, senderId, occurredAtMs, attributes,
    content: { data: { ...attributes, connectionId, messageId, ...(occurredAtMs === 0 && { providerTimeUnknown: true }),
      replyTarget: { chatId, chatType, messageId } }, parts }, ...(files.length && { files }) };
}

export class QQClient implements BotClient {
  #token?: { access: string; expires: number };
  constructor(readonly app: AppConnection & { channelMode?: 'guild' }, private readonly fetcher: typeof fetch = fetch) {}

  async #access(signal: AbortSignal) {
    if (this.#token && this.#token.expires > Date.now()) return this.#token.access;
    const response = await this.fetcher('https://bots.qq.com/app/getAppAccessToken',
      { ...jsonBody({ appId: this.app.appId, clientSecret: this.app.secret }), signal });
    const body = await apiJson('QQ Bot', response);
    const access = string(body.access_token, 'QQ Bot access token');
    this.#token = { access, expires: tokenExpiresAt(body.expires_in) };
    return access;
  }

  async #call(endpoint: string, body: Record<string, unknown> | FormData | undefined, signal: AbortSignal, token?: string) {
    const headers = { Authorization: 'QQBot ' + (token ?? await this.#access(signal)) };
    const request = body instanceof FormData ? { method: 'POST', headers, body, redirect: 'error' as const }
      : body ? jsonBody(body, headers) : { headers, redirect: 'error' as const };
    const response = await this.fetcher(api + endpoint, { ...request, signal });
    if (response.status === 401) this.#token = undefined;
    return apiJson('QQ Bot', response);
  }

  async #gateway(signal: AbortSignal) {
    const value = await this.#call('/gateway', undefined, signal);
    return trustedUrl(string(value.url, 'QQ Bot gateway'), 'wss:', gatewayDomains);
  }

  async verify(signal: AbortSignal) { await this.#gateway(signal); }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    const endpoint = await this.#gateway(signal);
    const access = 'QQBot ' + await this.#access(signal);
    let cursor = request.cursor, saved = checkpoint(cursor), received = saved?.sequence ?? null;
    let pending = Promise.resolve(), heartbeat: ReturnType<typeof setInterval> | undefined, hello: ReturnType<typeof setTimeout> | undefined;
    let waitingBeat = false, sessionInvalid = false;
    try {
      await withSocket(endpoint, signal, (frame, socket) => {
        const body = fields(frame.d);
        if (frame.op === 10) {
          if (hello) clearTimeout(hello);
          const interval = body.heartbeat_interval;
          if (!sequence(interval) || interval < 1) throw new Error('QQ Bot did not provide a gateway heartbeat interval.');
          socket.send(saved ? { op: 6, d: { token: access, session_id: saved.sessionId, seq: saved.sequence } }
            : { op: 2, d: { token: access, intents: this.app.channelMode === 'guild' ? 1 << 30 : 1 << 25, shard: [0, 1] } });
          if (heartbeat) clearInterval(heartbeat);
          heartbeat = setInterval(() => {
            if (waitingBeat) { socket.close(new Error('QQ Bot gateway did not acknowledge its heartbeat.')); return; }
            try { socket.send({ op: 1, d: received }); waitingBeat = true; } catch (error) { socket.close(error); }
          }, interval);
          return;
        }
        if (frame.op === 11) { waitingBeat = false; return; }
        if (frame.op === 7 || frame.op === 9) {
          sessionInvalid = frame.op === 9 && frame.d !== true;
          socket.close(new Error(sessionInvalid ? 'QQ Bot gateway session expired.' : 'QQ Bot gateway requested a reconnect.'));
          return;
        }
        if (frame.op !== 0) return;
        const index = sequence(frame.s) ? frame.s : undefined;
        if (index !== undefined) received = index;
        pending = pending.then(async () => {
          socket.signal.throwIfAborted();
          if (frame.t === 'READY') {
            saved = { sessionId: string(body.session_id, 'QQ Bot gateway session'), sequence: index ?? 0 };
            cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(saved), events: [],
              coverage: { kind: 'from', fromMs: Date.now() } })).cursor;
            return;
          }
          if (!saved) throw new Error('QQ Bot dispatched a message before establishing a session.');
          if (index === undefined && frame.t !== 'RESUMED') return;
          const nextSeq = index ?? saved.sequence;
          if (frame.t !== 'RESUMED' && nextSeq <= saved.sequence) return;
          const event = await qqEvent(frame.t, body, request.connectionId, this.fetcher, socket.signal);
          const next = { ...saved, sequence: Math.max(saved.sequence, nextSeq) };
          cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(next), events: event ? [event] : [] })).cursor;
          saved = next;
        }).catch(error => socket.close(error));
      }, socket => {
        hello = setTimeout(() => socket.close(new Error('QQ Bot gateway did not send its greeting.')), 30_000);
      });
    } catch (error) {
      await pending;
      if (cursor !== null && !signal.aborted && (sessionInvalid || error instanceof SocketClosed && [4006, 4007, 4009].includes(error.code))) {
        await owner.submit({ expectedCursor: cursor, nextCursor: null, events: [], coverage: { kind: 'from', fromMs: Date.now() } });
      }
      throw error;
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      if (hello) clearTimeout(hello);
      await pending;
    }
  }

  async #upload(base: string, file: Extract<Message, { bytes: Buffer }>, signal: AbortSignal) {
    if (file.bytes.length <= chunkThreshold) {
      const result = await this.#call(base + '/files', { file_type: 4, file_name: file.filename,
        file_data: file.bytes.toString('base64'), srv_send_msg: false }, signal);
      return string(result.file_info, 'QQ attachment reference');
    }
    const prepared = await this.#call(base + '/upload_prepare', { file_type: 4, file_name: file.filename, file_size: file.bytes.length,
      md5: md5(file.bytes), sha1: createHash('sha1').update(file.bytes).digest('hex'), md5_10m: md5(file.bytes.subarray(0, 10 * 1024 * 1024)) }, signal);
    const uploadId = string(prepared.upload_id, 'QQ upload ID'), size = prepared.block_size;
    if (!sequence(size) || size === 0 || !Array.isArray(prepared.parts) || prepared.parts.length !== Math.ceil(file.bytes.length / size)) {
      throw new Error('QQ Bot returned an incomplete upload plan.');
    }
    const indexed = prepared.parts.map(record).sort((a, b) => Number(a.index) - Number(b.index));
    for (const [index, part] of indexed.entries()) {
      if (part.index !== index + 1) throw new Error('QQ Bot returned an invalid upload part address.');
      const chunk = file.bytes.subarray(index * size, (index + 1) * size);
      const url = trustedUrl(string(part.presigned_url, 'QQ signed upload URL'), 'https:', mediaDomains);
      const uploaded = await this.fetcher(url, { method: 'PUT', redirect: 'error', body: new Uint8Array(chunk), signal });
      if (!uploaded.ok) throw new ProviderFailure('QQ Bot could not store the original file part.', uploaded.status);
      await this.#call(base + '/upload_part_finish', { upload_id: uploadId, part_index: index + 1, block_size: chunk.length, md5: md5(chunk) }, signal);
    }
    return string((await this.#call(base + '/files', { upload_id: uploadId }, signal)).file_info, 'QQ attachment reference');
  }

  async outbound(raw: unknown) {
    const target = record(raw), id = encodeURIComponent(string(target.chatId, 'QQ conversation'));
    if (target.chatType !== 'direct' && target.chatType !== 'group' && target.chatType !== 'channel') throw new Error('Select a QQ conversation.');
    const channel = target.chatType === 'channel';
    if (channel !== (this.app.channelMode === 'guild')) throw new ProviderFailure('Choose the QQ bot connection for this conversation type.', 409);
    const base = channel ? `/channels/${id}` : `/v2/${target.chatType === 'direct' ? 'users' : 'groups'}/${id}`;
    const messageId = typeof target.messageId === 'string' && target.messageId ? target.messageId : undefined;
    return {
      prepare: async (part: Message, signal: AbortSignal): Promise<Record<string, unknown>> => {
        if ('text' in part) return channel ? { content: part.text } : { msg_type: 0, content: part.text };
        if (channel) {
          if (!/^image\/(?:png|jpeg|gif|webp)$/.test(part.mimeType)) throw new ProviderFailure('QQ guild channels accept image uploads. The original file is in Varin.', 422);
          const form = new FormData();
          form.set('file_image', new Blob([new Uint8Array(part.bytes)], { type: part.mimeType }), part.filename);
          if (messageId) form.set('msg_id', messageId);
          return { form };
        }
        return { msg_type: 7, media: { file_info: await this.#upload(base, part, signal) } };
      },
      send: async (part: Record<string, unknown>, operation: string, index: number, signal: AbortSignal) => {
        const seq = createHash('sha256').update(JSON.stringify([operation, index])).digest().readUInt16BE();
        const reply = messageId ? { msg_id: messageId, ...(!channel && { msg_seq: seq }) } : {};
        const token = await prepareDispatch(() => this.#access(signal));
        const result = await this.#call(base + '/messages', part.form instanceof FormData ? part.form : { ...reply, ...part }, signal, token);
        return string(result.id, 'QQ delivery receipt');
      },
    };
  }
}
