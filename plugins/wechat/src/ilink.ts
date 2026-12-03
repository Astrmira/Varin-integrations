import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readJson, record, string } from '../../../shared/host.js';
import { ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import { rejectedHttpStatus } from '../../../shared/provider-error.js';

const home = 'https://ilinkai.weixin.qq.com';
const cdn = 'https://novac2c.cdn.weixin.qq.com/c2c';
// iLink interprets the initial version as its protocol generation. The suffix identifies this adapter.
const headers = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String(3 << 16) };
const base_info = { channel_version: '3.0.0-beta-1/Varin-0.1.0', bot_agent: 'Varin/0.1.0' };
const qrWait = 35_000;

function trusted(url: URL, suffixes: string[]) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !suffixes.some(suffix =>
    url.hostname === suffix || url.hostname.endsWith('.' + suffix))) throw new Error('WeChat returned an unexpected server address.');
  return url;
}

function apiOrigin(value: string) { return trusted(new URL(value), ['weixin.qq.com', 'wechat.com']).origin; }
function cdnURL(value: string) { return trusted(new URL(value), ['cdn.weixin.qq.com', 'qpic.cn']); }

export type Bot = { token: string; baseUrl: string; botId: string; peerId: string };
export type QR = { code: string; content: string; baseUrl: string };

export class WeChatError extends ProviderFailure {
  get sessionExpired() { return this.code === -14; }
}

function check(status: number, value: Record<string, unknown>) {
  const code = [value.ret, value.errcode].find((code): code is number => typeof code === 'number' && code !== 0);
  if (status >= 400 || code !== undefined) {
    const message = code === -14 || status === 401 ? 'WeChat ended the bot session. Pair it again in Connections.'
      : status >= 500 ? 'WeChat is temporarily unavailable.'
      : 'WeChat declined the request. For a reply, ask the paired account to send a new message. The result is in Varin.';
    throw new WeChatError(message, status, code, rejectedHttpStatus(status) || status < 400 && code !== undefined);
  }
}

async function responseJson(response: Response) {
  if (!response.ok) check(response.status, {});
  const value = await readJson(response);
  check(response.status, value);
  return value;
}

async function post(url: string, body: unknown, signal: AbortSignal, fetch: typeof globalThis.fetch, token?: string) {
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal, headers: { ...headers,
    'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64'),
    ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return responseJson(response);
}

export async function beginQR(signal: AbortSignal, fetch: typeof globalThis.fetch = globalThis.fetch): Promise<QR> {
  const json = await post(home + '/ilink/bot/get_bot_qrcode?bot_type=3', { local_token_list: [] }, signal, fetch);
  return { code: string(json.qrcode, 'WeChat QR identifier'), content: string(json.qrcode_img_content, 'WeChat QR contents'), baseUrl: home };
}

export type PairingStep = { status: 'wait' | 'scanned' | 'pin' | 'expired' | 'already_bound' }
  | { status: 'redirect'; baseUrl: string }
  | { status: 'confirmed'; bot: Bot };

export async function pollQR(qr: QR, pin: string | undefined, signal: AbortSignal,
  fetch: typeof globalThis.fetch = globalThis.fetch): Promise<PairingStep> {
  const url = new URL('/ilink/bot/get_qrcode_status', apiOrigin(qr.baseUrl));
  url.searchParams.set('qrcode', qr.code);
  if (pin) url.searchParams.set('verify_code', pin);
  const timeout = AbortSignal.timeout(qrWait + 5000);
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.any([signal, timeout]) }).catch(error => {
    if (timeout.aborted && !signal.aborted) return undefined;
    throw error;
  });
  if (!response) return { status: 'wait' };
  const json = await responseJson(response);
  const status = string(json.status, 'WeChat pairing status');
  if (status.includes('need_verifycode')) return { status: 'pin' };
  switch (status) {
    case 'confirmed': return { status, bot: { token: string(json.bot_token, 'WeChat bot token'), botId: string(json.ilink_bot_id, 'WeChat bot ID'),
      peerId: string(json.ilink_user_id, 'WeChat owner ID'), baseUrl: apiOrigin(typeof json.baseurl === 'string' && json.baseurl ? json.baseurl : qr.baseUrl) } };
    case 'scaned_but_redirect': return { status: 'redirect', baseUrl: apiOrigin('https://' + string(json.redirect_host, 'WeChat pairing server')) };
    case 'scaned': return { status: 'scanned' };
    case 'expired':
    case 'verify_code_blocked': return { status: 'expired' };
    case 'binded_redirect': return { status: 'already_bound' };
    case 'wait': return { status };
    default: throw new Error('WeChat returned an unrecognized pairing status. Start a new pairing.');
  }
}

function mediaURL(kind: 'upload' | 'download', full: unknown, parameter: unknown, filekey?: string) {
  if (typeof full === 'string' && full) return cdnURL(full);
  const url = new URL(cdn + '/' + kind);
  url.searchParams.set('encrypted_query_param', string(parameter, 'WeChat media reference'));
  if (filekey) url.searchParams.set('filekey', filekey);
  return url;
}

function hexKey(value: unknown) {
  if (typeof value !== 'string' || !/^[0-9a-f]{32}$/i.test(value)) throw new Error('WeChat returned an invalid media key.');
  return Buffer.from(value, 'hex');
}

function mediaKey(raw: Record<string, unknown>, media: Record<string, unknown>, isImage: boolean) {
  if (isImage && typeof raw.aeskey === 'string' && raw.aeskey) return hexKey(raw.aeskey);
  if (!media.aes_key && isImage) return undefined; // iLink also sends some images as plaintext.
  const decoded = Buffer.from(string(media.aes_key, 'WeChat media key'), 'base64');
  return decoded.length === 16 ? decoded : hexKey(decoded.toString('ascii'));
}

export type Item = Record<string, unknown>;

export class WeChatClient {
  constructor(readonly bot: Bot, private readonly fetch: typeof globalThis.fetch = globalThis.fetch) {}

  api(method: string, fields: Record<string, unknown>, signal: AbortSignal) {
    return post(`${apiOrigin(this.bot.baseUrl)}/ilink/bot/${method}`, { ...fields, base_info }, signal, this.fetch, this.bot.token);
  }

  async updates(cursor: string, waitMs: number, signal: AbortSignal): Promise<Record<string, unknown> | null> {
    const timeout = AbortSignal.timeout(waitMs + 10_000);
    return this.api('getupdates', { get_updates_buf: cursor }, AbortSignal.any([signal, timeout])).catch(error => {
      if (timeout.aborted && !signal.aborted) return null;
      throw error;
    });
  }

  async download(item: Item, isImage: boolean, signal: AbortSignal) {
    let url: URL, key: Buffer | undefined;
    try {
      const media = record(item.media);
      url = mediaURL('download', media.full_url, media.encrypt_query_param);
      key = mediaKey(item, media, isImage);
    } catch {
      throw new WeChatError('WeChat returned an invalid original attachment reference.', 422);
    }
    const response = await this.fetch(url, { signal, redirect: 'error' });
    if (!response.ok) throw new WeChatError('WeChat could not provide the original attachment.', response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!key) return bytes;
    const cipher = createDecipheriv('aes-128-ecb', key, null);
    try { return Buffer.concat([cipher.update(bytes), cipher.final()]); }
    catch { throw new WeChatError('WeChat returned an unreadable original attachment.', 422); }
  }

  async prepare(part: Message, signal: AbortSignal): Promise<Item> {
    if ('text' in part) return { type: 1, text_item: { text: part.text } };
    const key = randomBytes(16), filekey = randomBytes(16).toString('hex');
    // Send as a file to keep original bytes and filename intact.
    const cipher = createCipheriv('aes-128-ecb', key, null);
    const bytes = Buffer.concat([cipher.update(part.bytes), cipher.final()]);
    const upload = await this.api('getuploadurl', { filekey, media_type: 3, to_user_id: this.bot.peerId, rawsize: part.bytes.length,
      rawfilemd5: createHash('md5').update(part.bytes).digest('hex'), filesize: bytes.length, no_need_thumb: true, aeskey: key.toString('hex') }, signal);
    const url = mediaURL('upload', upload.upload_full_url, upload.upload_param, filekey);
    const response = await this.fetch(url, { method: 'POST', signal, redirect: 'error', headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(bytes) });
    if (!response.ok) throw new WeChatError('WeChat could not upload the original file. It is still in Varin.', response.status);
    const parameter = response.headers.get('x-encrypted-param');
    if (!parameter) throw new Error('WeChat did not return a receipt for the uploaded file.');
    return { type: 4, file_item: { file_name: part.filename, len: String(part.bytes.length),
      media: { encrypt_query_param: parameter, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 } } };
  }

  async send(item: Item, contextToken: string, id: string, signal: AbortSignal) {
    const result = await this.api('sendmessage', { msg: { from_user_id: '', to_user_id: this.bot.peerId, client_id: id,
      message_type: 2, message_state: 2, context_token: contextToken, item_list: [item] } }, signal);
    if (typeof result.message_id === 'number' || typeof result.message_id === 'string' && result.message_id) return String(result.message_id);
    if (result.ret === 0) return id;
    throw new Error('WeChat did not return an explicit send receipt.');
  }
}
