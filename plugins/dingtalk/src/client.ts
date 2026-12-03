import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, safeFilename, string } from '../../../shared/host.js';
import { prepareDispatch, ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import { tokenExpiresAt } from '../../../shared/provider-error.js';
import type { AppConnection, BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { apiJson, attachmentUrl, collectFiles, downloadFile, eventFile, fields, jsonBody, providerTime, trustedUrl, withSocket } from '../../../shared/provider-network.js';

const api = 'https://api.dingtalk.com';
const oapi = 'https://oapi.dingtalk.com';
const topic = '/v1.0/im/bot/messages/get';

export async function dingEvent(raw: Record<string, unknown>, appId: string, connectionId: string, download: DingClient['download'],
  signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
  if (raw.robotCode !== appId || (raw.conversationType !== '1' && raw.conversationType !== '2')) return;
  const chatType = raw.conversationType === '2' ? 'group' : 'direct';
  const chatId = string(raw.conversationId, 'DingTalk conversation'), eventId = string(raw.msgId, 'DingTalk message');
  const senderStaffId = typeof raw.senderStaffId === 'string' && raw.senderStaffId ? raw.senderStaffId : undefined;
  const senderId = senderStaffId ?? string(raw.senderId, 'DingTalk sender'), occurredAtMs = providerTime(raw.createAt);
  const target = chatType === 'group' ? { chatId, chatType } : senderStaffId ? { chatId: senderStaffId, chatType } : null;
  const attributes = { chatId, senderId, chatType };
  const content = fields(raw.content);
  const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
  const text = raw.msgtype === 'text' ? fields(raw.text).content : content.recognition;
  if (typeof text === 'string' && text.trim()) parts.push({ kind: 'text', text: text.trim() });
  const items = Array.isArray(content.richText) ? content.richText.map(fields) : [content];
  for (const [index, item] of items.entries()) {
    if (typeof item.text === 'string' && item.text) parts.push({ kind: 'text', text: item.text });
    if (typeof item.downloadCode !== 'string' || !item.downloadCode) continue;
    const kind = typeof item.type === 'string' ? item.type : typeof raw.msgtype === 'string' ? raw.msgtype : 'file';
    const filename = safeFilename(item.fileName, `dingtalk-${kind}.bin`);
    const code = item.downloadCode;
    await collectFiles(files, parts, filename, async () => {
      const original = await download(code, signal);
      return eventFile(String(index), item.fileName ?? original.filename, original.mime, original.bytes, filename);
    });
  }
  if (!parts.length && !files.length) return;
  return { eventId, objectId: `${chatType}:${chatId}`, senderId, occurredAtMs, attributes,
    content: { data: { ...attributes, connectionId, messageId: eventId, replyTarget: target, ...(occurredAtMs === 0 && { providerTimeUnknown: true }) }, parts },
    ...(files.length && { files }) };
}

type Token = { access: string; expires: number };
export class DingClient implements BotClient {
  #token?: Token;
  #mediaToken?: Token;
  constructor(readonly app: AppConnection, private readonly fetcher: typeof fetch = fetch) {}

  async #access(signal: AbortSignal) {
    if (this.#token && this.#token.expires > Date.now()) return this.#token.access;
    const response = await this.fetcher(api + '/v1.0/oauth2/accessToken',
      { ...jsonBody({ appKey: this.app.appId, appSecret: this.app.secret }), signal });
    const body = await apiJson('DingTalk', response);
    const access = string(body.accessToken, 'DingTalk access token');
    this.#token = { access, expires: tokenExpiresAt(body.expireIn) };
    return access;
  }

  async #oapiAccess(signal: AbortSignal) {
    if (this.#mediaToken && this.#mediaToken.expires > Date.now()) return this.#mediaToken.access;
    const url = new URL(oapi + '/gettoken');
    url.searchParams.set('appkey', this.app.appId);
    url.searchParams.set('appsecret', this.app.secret);
    const body = await apiJson('DingTalk', await this.fetcher(url, { redirect: 'error', signal }));
    const access = string(body.access_token, 'DingTalk media token');
    this.#mediaToken = { access, expires: tokenExpiresAt(body.expires_in) };
    return access;
  }

  async #endpoint(signal: AbortSignal) {
    const response = await this.fetcher(api + '/v1.0/gateway/connections/open', {
      ...jsonBody({ clientId: this.app.appId, clientSecret: this.app.secret, ua: 'Varin',
        subscriptions: [{ type: 'CALLBACK', topic }] }, { Accept: 'application/json' }), signal,
    });
    const body = await apiJson('DingTalk Stream', response);
    const url = trustedUrl(string(body.endpoint, 'DingTalk Stream gateway'), 'wss:', ['dingtalk.com', 'dingtalk.net']);
    url.searchParams.set('ticket', string(body.ticket, 'DingTalk Stream ticket'));
    return url;
  }

  async #call(endpoint: string, payload: Record<string, unknown>, signal: AbortSignal, token?: string) {
    const response = await this.fetcher(api + endpoint, { ...jsonBody(payload, { 'x-acs-dingtalk-access-token': token ?? await this.#access(signal) }), signal });
    if (response.status === 401) this.#token = undefined;
    return apiJson('DingTalk', response);
  }

  async download(code: string, signal: AbortSignal) {
    const resolved = await this.#call('/v1.0/robot/messageFiles/download', { downloadCode: code, robotCode: this.app.appId }, signal);
    const location = attachmentUrl(resolved.downloadUrl, 'DingTalk',
      ['dingtalk.com', 'dingtalk.net', 'aliyuncs.com', 'aliyun.com', 'alibaba.com', 'alicdn.com']);
    return downloadFile('DingTalk', location, signal, this.fetcher);
  }

  async verify(signal: AbortSignal) { await Promise.all([this.#access(signal), this.#endpoint(signal)]); }

  async receive(request: VarinEventReceiveRequest, receiver: EventSink, signal: AbortSignal) {
    const url = await this.#endpoint(signal);
    let cursor = request.cursor, pending = Promise.resolve();
    try {
      await withSocket(url, signal, (frame, socket) => {
        const headers = fields(frame.headers);
        if (frame.type === 'SYSTEM') {
          if (headers.topic === 'ping' || headers.topic === 'disconnect') {
            socket.send({ code: 200, message: 'OK', headers, data: frame.data });
            if (headers.topic === 'disconnect') socket.close(new Error('DingTalk requested a Stream reconnect.'));
          }
          return;
        }
        if (frame.type !== 'CALLBACK' || headers.topic !== topic) return;
        const deliveryId = string(headers.messageId, 'DingTalk delivery ID');
        pending = pending.then(async () => {
          socket.signal.throwIfAborted();
          const raw = record(typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data);
          const event = await dingEvent(raw, this.app.appId, request.connectionId, this.download.bind(this), socket.signal);
          if (event) cursor = (await receiver.submit({ expectedCursor: cursor, nextCursor: event.eventId, events: [event] })).cursor;
          socket.send({ code: 200, message: 'OK', headers: { contentType: 'application/json', messageId: deliveryId }, data: '{"response":{}}' });
        }).catch(error => socket.close(error));
      }, socket => {
        pending = receiver.submit({ expectedCursor: cursor, nextCursor: cursor, events: [], coverage: { kind: 'from', fromMs: Date.now() } })
          .then(receipt => { cursor = receipt.cursor; }).catch(error => socket.close(error));
      });
    } finally { await pending; }
  }

  async outbound(raw: unknown) {
    const target = record(raw), chatId = string(target.chatId, 'DingTalk destination');
    if (target.chatType !== 'direct' && target.chatType !== 'group') throw new Error('Select a DingTalk private or group conversation.');
    const group = target.chatType === 'group';
    const endpoint = group ? '/v1.0/robot/groupMessages/send' : '/v1.0/robot/oToMessages/batchSend';
    const routing = group ? { openConversationId: chatId } : { userIds: [chatId] };
    return {
      prepare: async (part: Message, signal: AbortSignal) => {
        if ('text' in part) return { msgKey: 'sampleText', msgParam: JSON.stringify({ content: part.text }) };
        const url = new URL(oapi + '/media/upload');
        url.searchParams.set('access_token', await this.#oapiAccess(signal));
        url.searchParams.set('type', 'file');
        const media = new FormData();
        media.set('media', new Blob([new Uint8Array(part.bytes)], { type: part.mimeType }), part.filename);
        const response = await this.fetcher(url, { method: 'POST', redirect: 'error', body: media, signal });
        const body = await apiJson('DingTalk', response);
        return { msgKey: 'sampleFile', msgParam: JSON.stringify({ mediaId: string(body.media_id, 'DingTalk media ID'),
          fileName: part.filename, fileType: part.filename.match(/\.([^.]+)$/)?.[1] ?? 'file' }) };
      },
      send: async (part: Record<string, unknown>, _operation: string, _index: number, signal: AbortSignal) => {
        const token = await prepareDispatch(() => this.#access(signal));
        const receipt = await this.#call(endpoint, { robotCode: this.app.appId, ...routing, ...part }, signal, token);
        if (!group && Array.isArray(receipt.invalidStaffIdList) && receipt.invalidStaffIdList.includes(chatId))
          throw new ProviderFailure('DingTalk rejected this user as a recipient. The result is still in Varin.', 200, 'recipient_unavailable', true);
        if (!group && Array.isArray(receipt.flowControlledStaffIdList) && receipt.flowControlledStaffIdList.includes(chatId))
          throw new ProviderFailure('DingTalk rate-limited delivery to this user. The result is still in Varin.', 200, 'recipient_rate_limited', true);
        return string(receipt.processQueryKey, 'DingTalk delivery receipt');
      },
    };
  }
}
