import { createHmac, timingSafeEqual } from 'node:crypto';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, string } from '../../../shared/host.js';
import { type BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { type Message, ProviderFailure } from '../../../shared/message-delivery.js';
import { apiJson, attachmentUrl, collectFiles, eventFile, fields, jsonBody, providerTime, responseFilename } from '../../../shared/provider-network.js';
import { runWebhook, WebhookError, webhookJson } from '../../../shared/webhook.js';

type Config = { phoneId: string; token: string; appSecret: string; verifyToken: string; port: number };
const graph = 'https://graph.facebook.com/v26.0/';
const mediaTypes = ['image', 'video', 'audio', 'document', 'sticker'];
const extensions: Record<string, string> = { image: '.jpg', video: '.mp4', audio: '.ogg', sticker: '.webp' };
const rows = (raw: unknown) => Array.isArray(raw) ? raw.map(fields) : [];
const isBusinessScopedId = (value: unknown): value is string => typeof value === 'string' && /^[A-Z]{2}\.\d+$/.test(value);

export function phoneNumber(raw: unknown, label: string) {
  const value = string(raw, label).trim();
  if (!/^\d+$/.test(value)) throw new Error(label + ' must contain digits only.');
  return value;
}

function matches(supplied: string, expected: string) {
  const bytes = Buffer.from(supplied), value = Buffer.from(expected);
  return bytes.length === value.length && timingSafeEqual(bytes, value);
}

export class WhatsAppClient implements BotClient {
  constructor(private readonly config: Config, private readonly fetcher: typeof fetch = fetch) {}

  #headers() { return { Authorization: 'Bearer ' + this.config.token }; }

  async #call(path: string, signal: AbortSignal, init: RequestInit = {}) {
    return apiJson('WhatsApp', await this.fetcher(graph + path, { ...init, signal, redirect: 'error', headers: { ...this.#headers(), ...init.headers } }));
  }

  async verify(signal: AbortSignal) {
    const profile = await this.#call(this.config.phoneId + '?fields=id,display_phone_number', signal);
    if (profile.id !== this.config.phoneId || typeof profile.display_phone_number !== 'string') throw new Error('WhatsApp did not identify this business phone number.');
  }

  async incoming(raw: unknown, connectionId: string, signal: AbortSignal) {
    const events: VarinIncomingEvent[] = [];
    const payload = fields(raw);
    if (payload.object !== 'whatsapp_business_account') return events;
    for (const entry of rows(payload.entry)) for (const change of rows(entry.changes)) {
      const value = fields(change.value);
      if (change.field !== 'messages' || fields(value.metadata).phone_number_id !== this.config.phoneId) continue;
      for (const message of rows(value.messages)) {
        const { id, from, from_user_id: scopedId, type } = message;
        const sender = isBusinessScopedId(scopedId) ? scopedId : typeof from === 'string' && /^\d+$/.test(from) ? from : undefined;
        if (typeof id !== 'string' || !id || !sender || typeof type !== 'string') continue;
        const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
        const content = fields(message[type]);
        const text = type === 'text' ? content.body : content.caption;
        if (typeof text === 'string' && text) parts.push({ kind: 'text', text });
        if (mediaTypes.includes(type) && typeof content.id === 'string') {
          const mediaId = content.id;
          await collectFiles(files, parts, 'WhatsApp ' + type, async () => {
            const media = await this.#call(encodeURIComponent(mediaId) + '?phone_number_id=' + this.config.phoneId, signal);
            const url = attachmentUrl(media.url, 'WhatsApp', ['facebook.com', 'fbcdn.net', 'fbsbx.com']);
            const response = await this.fetcher(url, { headers: this.#headers(), signal, redirect: 'error' });
            if (!response.ok) throw new ProviderFailure('WhatsApp could not provide the original file.', response.status);
            return eventFile(mediaId, content.filename ?? responseFilename(response), media.mime_type ?? content.mime_type ?? response.headers.get('content-type'),
              Buffer.from(await response.arrayBuffer()), type + (extensions[type] ?? ''));
          });
        }
        if (!parts.length && !files.length) continue;
        const attributes = { chatId: sender, senderId: sender, chatType: 'direct' };
        events.push({ eventId: id, objectId: sender, senderId: sender, occurredAtMs: providerTime(message.timestamp), attributes,
          content: { data: { ...attributes, connectionId, messageId: id, replyTarget: { chatId: sender, messageId: id } }, parts }, ...(files.length && { files }) });
      }
    }
    return events;
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    return runWebhook(this.config.port, 3 * 1024 * 1024, request, owner, signal, {
      challenge: query => {
        const challenge = query.get('hub.challenge');
        return query.get('hub.mode') === 'subscribe' && challenge !== null &&
          matches(query.get('hub.verify_token') ?? '', this.config.verifyToken) ? { status: 200, body: challenge } : { status: 403 };
      },
      events: (headers, raw) => {
        const sha = 'sha256=' + createHmac('sha256', this.config.appSecret).update(raw).digest('hex');
        const signature = headers['x-hub-signature-256'];
        if (typeof signature !== 'string' || !matches(signature, sha)) throw new WebhookError(401);
        return this.incoming(webhookJson(raw), request.connectionId, signal);
      },
    });
  }

  async outbound(raw: unknown) {
    const target = record(raw);
    const address = isBusinessScopedId(target.chatId) ? { recipient: target.chatId } : { to: phoneNumber(target.chatId, 'WhatsApp recipient') };
    const context = typeof target.messageId === 'string' && target.messageId ? { context: { message_id: target.messageId } } : {};
    return {
      prepare: async (part: Message, signal: AbortSignal) => {
        if ('text' in part) return { type: 'text', text: { body: part.text } };
        const form = new FormData();
        form.append('messaging_product', 'whatsapp');
        form.append('file', new Blob([new Uint8Array(part.bytes)], { type: part.mimeType }), part.filename);
        const uploaded = await this.#call(this.config.phoneId + '/media', signal, { method: 'POST', body: form });
        const type = ['image/jpeg', 'image/png'].includes(part.mimeType) ? 'image'
          : ['video/mp4', 'video/3gpp'].includes(part.mimeType) ? 'video'
          : ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'].includes(part.mimeType) ? 'audio'
          : part.mimeType === 'image/webp' ? 'sticker' : 'document';
        return { type, [type]: { id: string(uploaded.id, 'WhatsApp media ID'), ...(type === 'document' && { filename: part.filename }) } };
      },
      send: async (part: Record<string, unknown>, _operation: string, _index: number, signal: AbortSignal) => {
        const result = await this.#call(this.config.phoneId + '/messages', signal, jsonBody({ messaging_product: 'whatsapp',
          recipient_type: 'individual', ...address, ...context, ...part }));
        return string(rows(result.messages)[0]?.id, 'WhatsApp message receipt');
      },
    };
  }
}
