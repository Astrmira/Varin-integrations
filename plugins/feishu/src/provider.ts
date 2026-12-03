import { createHash } from 'node:crypto';
import { readJson, record, string } from '../../../shared/host.js';

export type FeishuCredentials = { appId: string; appSecret: string; platform: 'feishu' | 'lark' };
export type Destination = { chatId: string } | { replyTo: string; inThread?: boolean };
export const domains = { feishu: 'https://open.feishu.cn', lark: 'https://open.larksuite.com' } as const;

export class FeishuError extends Error {
  constructor(readonly status: number, readonly code?: number) {
    super(`Feishu request failed (HTTP ${status}${code === undefined ? '' : `, code ${code}`}).`);
  }
  get rejected() { return this.status < 500 && (this.code !== undefined || this.status >= 400 && this.status < 500 && this.status !== 408); }
}

export function parseCredentials(value: unknown): FeishuCredentials {
  const input = record(value);
  if (input.platform !== 'feishu' && input.platform !== 'lark') throw new Error('Choose Feishu or Lark.');
  return { appId: string(input.appId, 'App ID').trim(), appSecret: string(input.appSecret, 'App Secret').trim(), platform: input.platform };
}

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

export class FeishuClient {
  readonly domain: string;
  #token?: { value: string; expiresAt: number };
  #refresh?: Promise<string>;

  constructor(readonly config: FeishuCredentials, readonly fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.domain = domains[config.platform];
  }

  async #json(response: Response): Promise<Record<string, unknown>> {
    const data = await readJson(response);
    const code = typeof data.code === 'number' ? data.code : undefined;
    if (!response.ok || code !== 0) throw new FeishuError(response.status, code && code !== 0 ? code : undefined);
    return data;
  }

  #authenticate(signal: AbortSignal): Promise<string> {
    if (this.#token && this.#token.expiresAt > Date.now()) return Promise.resolve(this.#token.value);
    if (!this.#refresh) this.#refresh = (async () => {
      const response = await this.fetch(`${this.domain}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: this.config.appId, app_secret: this.config.appSecret }), signal,
      });
      const body = await this.#json(response);
      const value = string(body.tenant_access_token, 'Tenant access token');
      if (typeof body.expire === 'number' && body.expire > 0) this.#token = { value, expiresAt: Date.now() + (body.expire - 30) * 1_000 };
      return value;
    })().finally(() => { this.#refresh = undefined; });
    return this.#refresh;
  }

  async #request(path: string, signal: AbortSignal, body?: Record<string, unknown> | FormData): Promise<Response> {
    const authorization = `Bearer ${await this.#authenticate(signal)}`;
    return this.fetch(`${this.domain}/open-apis${path}`, {
      headers: { Authorization: authorization, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) } : {}), redirect: 'error', signal,
    });
  }

  async verify(signal: AbortSignal) {
    // A token proves the app credentials. Listing chats also proves the bot API is usable.
    await this.chats(undefined, signal);
  }

  async prepare(signal: AbortSignal) { await this.#authenticate(signal); }

  async driveChildren(folder: string, cursor: string | undefined, signal: AbortSignal) {
    const query = new URLSearchParams({ folder_token: folder, page_size: '100', ...(cursor && { page_token: cursor }) });
    return record((await this.#json(await this.#request('/drive/v1/files?' + query, signal))).data);
  }

  async documentText(type: 'doc' | 'docx', token: string, signal: AbortSignal) {
    const path = type === 'docx' ? '/docx/v1/documents/' : '/doc/v2/';
    const data = record((await this.#json(await this.#request(path + encodeURIComponent(token) + '/raw_content', signal))).data);
    if (typeof data.content !== 'string') throw new Error('Feishu did not return document text.');
    return data.content;
  }

  async driveFile(token: string, signal: AbortSignal) {
    const response = await this.#request('/drive/v1/files/' + encodeURIComponent(token) + '/download', signal);
    if (!response.ok) throw new FeishuError(response.status);
    const mime = response.headers.get('content-type') ?? 'application/octet-stream';
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.headers.has('content-disposition') && mime.startsWith('application/json')) {
      let value;
      try { value = JSON.parse(bytes.toString('utf8')); } catch { /* It may be a regular file. */ }
      if (typeof value?.code === 'number' && value.code !== 0) throw new FeishuError(response.status, value.code);
    }
    return { bytes, mime };
  }

  async chats(cursor: string | undefined, signal: AbortSignal) {
    const args = new URLSearchParams({ page_size: '50' });
    if (cursor) args.set('page_token', cursor);
    const body = record((await this.#json(await this.#request(`/im/v1/chats?${args}`, signal))).data);
    const values = Array.isArray(body.items) ? body.items : [];
    return { chats: values.flatMap(raw => {
      const item = record(raw);
      return typeof item.chat_id === 'string' ? [{ chatId: item.chat_id, name: typeof item.name === 'string' && item.name ? item.name : item.chat_id }] : [];
    }), nextCursor: body.has_more && typeof body.page_token === 'string' ? body.page_token : null };
  }

  async resource(messageId: string, key: string, kind: 'image' | 'file', signal: AbortSignal) {
    const file = await this.#request(`/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(key)}?type=${kind}`, signal);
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
    const data = record((await this.#json(await this.#request(`/im/v1/${kind === 'file' ? 'files' : 'images'}`, signal, form))).data);
    return string(data[kind === 'file' ? 'file_key' : 'image_key'], 'Uploaded resource key');
  }

  async send(target: Destination, type: 'text' | 'post' | 'file' | 'image', content: Record<string, unknown>, uuid: string, signal: AbortSignal) {
    const original = { msg_type: type, content: JSON.stringify(content), uuid };
    const response = 'replyTo' in target
      ? await this.#request(`/im/v1/messages/${encodeURIComponent(target.replyTo)}/reply`, signal, { ...original, reply_in_thread: target.inThread ?? false })
      : await this.#request('/im/v1/messages?receive_id_type=chat_id', signal, { ...original, receive_id: target.chatId });
    const data = record((await this.#json(response)).data);
    return string(data.message_id, 'Published message ID');
  }
}
