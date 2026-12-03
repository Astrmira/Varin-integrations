import { createHash } from 'node:crypto';
import { readJson, record, string } from '../../../shared/host.js';
import { prepareDispatch } from '../../../shared/message-delivery.js';
import { FeishuApi, FeishuError, type FeishuCredentials } from '../../../shared/feishu-api.js';
export { FeishuError, parseCredentials } from '../../../shared/feishu-api.js';

export type Destination = { chatId: string } | { replyTo: string; inThread?: boolean };
export function connectionId(config: Pick<FeishuCredentials, 'platform' | 'appId'>) {
  return `${config.platform}:${config.appId}`;
}

export function destination(value: unknown): Destination {
  const target = record(value);
  if (typeof target.replyTo === 'string' && target.replyTo) return { replyTo: target.replyTo, inThread: target.inThread === true };
  return { chatId: string(target.chatId, 'Chat ID') };
}

export function messageNonce(operation: string, index: number) {
  // Feishu's message UUID supports up to 50 characters. Same original action and part give the same key.
  return createHash('sha256').update(JSON.stringify([operation, index])).digest('base64url');
}

export class FeishuClient extends FeishuApi {
  async verify(signal: AbortSignal) {
    // A token proves the app credentials. Listing chats also proves the bot API is usable.
    await this.chats(undefined, signal);
  }

  async chats(cursor: string | undefined, signal: AbortSignal) {
    const args = new URLSearchParams({ page_size: '50' });
    if (cursor) args.set('page_token', cursor);
    const body = record((await this.json(await this.request(`/im/v1/chats?${args}`, signal))).data);
    const values = Array.isArray(body.items) ? body.items : [];
    return { chats: values.flatMap(raw => {
      const item = record(raw);
      return typeof item.chat_id === 'string' ? [{ chatId: item.chat_id, name: typeof item.name === 'string' && item.name ? item.name : item.chat_id }] : [];
    }), nextCursor: body.has_more && typeof body.page_token === 'string' ? body.page_token : null };
  }

  async resource(messageId: string, key: string, kind: 'image' | 'file', signal: AbortSignal) {
    const file = await this.request(`/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(key)}?type=${kind}`, signal);
    if (!file.ok || !file.headers.has('content-disposition') && file.headers.get('content-type')?.startsWith('application/json')) {
      const error = await file.json().catch(() => ({})) as { code?: number };
      throw new FeishuError(file.status, typeof error.code === 'number' ? error.code : undefined);
    }
    return { bytes: Buffer.from(await file.arrayBuffer()), mime: file.headers.get('content-type')?.split(';')[0] || 'application/octet-stream' };
  }

  async upload(bytes: Buffer, filename: string, kind: 'image' | 'file', signal: AbortSignal) {
    const form = new FormData();
    if (kind === 'image') {
      form.set('image_type', 'message');
      form.set('image', new Blob([new Uint8Array(bytes)]), filename);
    } else {
      form.set('file_type', 'stream');
      form.set('file_name', filename);
      form.set('file', new Blob([new Uint8Array(bytes)]), filename);
    }
    const data = record((await this.json(await this.request(`/im/v1/${kind === 'file' ? 'files' : 'images'}`, signal, form))).data);
    return string(data[kind === 'file' ? 'file_key' : 'image_key'], 'Uploaded resource key');
  }

  async send(target: Destination, type: 'text' | 'post' | 'file' | 'image', content: Record<string, unknown>, uuid: string, signal: AbortSignal) {
    const original = { msg_type: type, content: JSON.stringify(content), uuid };
    const token = await prepareDispatch(() => this.authenticate(signal));
    const response = 'replyTo' in target
      ? await this.request(`/im/v1/messages/${encodeURIComponent(target.replyTo)}/reply`, signal, { ...original, reply_in_thread: target.inThread ?? false }, token)
      : await this.request('/im/v1/messages?receive_id_type=chat_id', signal, { ...original, receive_id: target.chatId }, token);
    const data = record((await this.json(response)).data);
    return string(data.message_id, 'Published message ID');
  }
}
