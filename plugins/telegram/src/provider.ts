import { setTimeout as delay } from 'node:timers/promises';
import { readJson, record, string } from '../../../shared/host.js';
import { ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import { rejectedHttpStatus, retryDelay } from '../../../shared/provider-error.js';

const origin = 'https://api.telegram.org';
const longPollSeconds = 35;
const fileLimit = 20_000_000;
const uploadLimit = 50_000_000;

export function numberId(value: unknown, label: string, positive = true): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || (positive ? value < 1 : value === 0)) throw new Error(`Telegram returned an invalid ${label}.`);
  return value;
}

export function chatId(value: unknown) {
  const id = string(value, 'Telegram chat ID');
  if (!/^-?[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) throw new Error('Enter the numeric Telegram chat ID.');
  return id;
}

export function destination(value: unknown) {
  const input = record(value);
  return { chat_id: chatId(input.chatId),
    ...(input.topicId !== undefined && { message_thread_id: numberId(input.topicId, 'topic ID') }),
    ...(input.messageId !== undefined && { reply_parameters: { message_id: numberId(input.messageId, 'message ID') } }) };
}

export class TelegramClient {
  constructor(private readonly token: string, private readonly fetch: typeof globalThis.fetch = globalThis.fetch) {}

  async api(method: string, payload: Record<string, unknown> | FormData, signal: AbortSignal): Promise<unknown> {
    const response = await this.fetch(`${origin}/bot${this.token}/${method}`, { method: 'POST', redirect: 'error', signal,
      ...(payload instanceof FormData ? { body: payload } : { body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } }) });
    if (response.status >= 500) throw new ProviderFailure('Telegram is temporarily unavailable.', response.status);
    const envelope = await readJson(response).catch(error => {
      if (response.status >= 400) throw new ProviderFailure('Telegram rejected the request.', response.status);
      throw error;
    });
    if (!response.ok || envelope.ok === false) {
      const code = typeof envelope.error_code === 'number' ? envelope.error_code : response.status;
      const retry = envelope.parameters && typeof envelope.parameters === 'object' ? record(envelope.parameters).retry_after : undefined;
      const message = code === 401 ? 'The Telegram bot token was rejected. Reconnect the bot.'
        : code === 409 ? 'Telegram already has another receiver for this bot. Stop that receiver or remove its webhook first.'
        : code === 403 ? 'Telegram does not allow this bot to send to that chat.'
        : code === 429 ? 'Telegram asked the bot to slow down.'
        : 'Telegram rejected the request. Verify the destination, the original message, and the bot permissions.';
      throw new ProviderFailure(message, response.status, code, rejectedHttpStatus(response.status) || response.ok && rejectedHttpStatus(code),
        typeof retry === 'number' ? retryDelay(retry) : retryDelay(response.headers.get('retry-after')));
    }
    if (envelope.ok !== true) throw new Error('Telegram did not return a valid receipt.');
    return envelope.result;
  }

  async verify(signal: AbortSignal) {
    const [me, webhook] = await Promise.all([this.api('getMe', {}, signal), this.api('getWebhookInfo', {}, signal)]);
    if (record(webhook).url) throw new Error('This Telegram bot has a webhook. Remove it at the current Host before connecting it to Varin.');
    const profile = record(me);
    return { id: numberId(profile.id, 'bot ID'), username: string(profile.username, 'Telegram bot username') };
  }

  async chat(value: unknown, signal: AbortSignal) {
    const raw = record(await this.api('getChat', { chat_id: chatId(value) }, signal));
    return { chatId: String(numberId(raw.id, 'chat ID', false)), name: String(raw.title ?? raw.first_name ?? raw.username ?? raw.id),
      type: string(raw.type, 'Telegram chat type') };
  }

  async updates(offset: number | undefined, signal: AbortSignal) {
    const request = { ...(offset !== undefined && { offset }), timeout: longPollSeconds, allowed_updates: ['message'] };
    for (;;) {
      try {
        const result = await this.api('getUpdates', request, AbortSignal.any([signal, AbortSignal.timeout((longPollSeconds + 10) * 1000)]));
        if (!Array.isArray(result)) throw new Error('Telegram did not return an updates list.');
        return result.map(record);
      } catch (error) {
        if (!(error instanceof ProviderFailure) || !error.retryAfter) throw error;
        await delay(error.retryAfter, undefined, { signal });
      }
    }
  }

  async download(file: Record<string, unknown>, signal: AbortSignal) {
    if (typeof file.file_size === 'number' && file.file_size > fileLimit) throw new ProviderFailure('The Telegram Bot API download limit is 20 MB.', 413);
    const id = string(file.file_id, 'Telegram file ID');
    const result = record(await this.api('getFile', { file_id: id }, signal));
    const segments = string(result.file_path, 'Telegram file path').split('/');
    if (segments.some(segment => !segment || segment === '.' || segment === '..')) throw new Error('Telegram returned an invalid file path.');
    const url = `${origin}/file/bot${this.token}/${segments.map(encodeURIComponent).join('/')}`;
    const response = await this.fetch(url, { signal, redirect: 'error' });
    if (!response.ok) throw new ProviderFailure('Telegram could not provide this original file.', response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    const expected = result.file_size ?? file.file_size;
    if (typeof expected === 'number' && bytes.length !== expected) throw new Error('Telegram returned an incomplete original file.');
    return { bytes, filename: segments.at(-1)!, mime: response.headers.get('content-type')?.split(';')[0] };
  }

  prepare(target: ReturnType<typeof destination>, part: Message) {
    if ('text' in part) return { method: 'sendMessage', body: { ...target, text: part.text } };
    if (part.bytes.length > uploadLimit) throw new ProviderFailure('The Telegram Bot API document upload limit is 50 MB. The original is in Varin.', 413);
    const form = new FormData();
    for (const [key, value] of Object.entries(target)) form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    form.set('document', new Blob([new Uint8Array(part.bytes)], { type: part.mimeType }), part.filename);
    return { method: 'sendDocument', body: form };
  }

  async send(prepared: ReturnType<TelegramClient['prepare']>, signal: AbortSignal) {
    const message = record(await this.api(prepared.method, prepared.body, signal));
    return String(numberId(message.message_id, 'message receipt'));
  }
}
