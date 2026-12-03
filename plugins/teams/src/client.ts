import { createPublicKey, verify as verifySignature } from 'node:crypto';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, string } from '../../../shared/host.js';
import { type BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { type Message, prepareDispatch, ProviderFailure } from '../../../shared/message-delivery.js';
import { apiJson, attachmentUrl, collectFiles, eventFile, fields, jsonBody, providerTime, responseFilename, trustedUrl } from '../../../shared/provider-network.js';
import { runWebhook, WebhookError, webhookJson } from '../../../shared/webhook.js';

type Config = { appId: string; tenantId: string; secret: string; port: number; driveId: string; folderId: string };
const connector = 'https://api.botframework.com';
const jwks = 'https://login.botframework.com/v1/.well-known/keys';
const graph = 'https://graph.microsoft.com';
const connectorHosts = ['smba.trafficmanager.net'];
const fileHosts = ['sharepoint.com', '1drv.com', 'onedrive.com'];
const encode = encodeURIComponent;
const rows = (raw: unknown) => Array.isArray(raw) ? raw.map(fields) : [];

function connectorUrl(value: unknown) {
  const url = trustedUrl(string(value, 'Teams service URL'), 'https:', connectorHosts);
  if (url.hash || url.search) throw new Error('Invalid Teams service URL.');
  return url.href.replace(/\/$/, '');
}

function jwtPart(value: string) {
  try { return record(JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))); }
  catch { throw new WebhookError(401); }
}

function markdownLabel(value: string) {
  return Array.from(value, char => '\\[]`*_'.includes(char) ? '\\' + char : char).join('');
}

export class TeamsClient implements BotClient {
  #keys: Record<string, unknown>[] = [];
  #keyRefresh = 0;
  #tokens = new Map<string, { value: string; expiry: number }>();

  constructor(private readonly config: Config, private readonly fetcher: typeof fetch = fetch) {}

  async #token(resource: string, signal: AbortSignal) {
    const old = this.#tokens.get(resource);
    if (old && old.expiry > Date.now()) return old.value;
    const form = new URLSearchParams({ grant_type: 'client_credentials', scope: resource + '/.default',
      client_id: this.config.appId, client_secret: this.config.secret });
    const reply = await apiJson('Microsoft Entra', await this.fetcher('https://login.microsoftonline.com/' + this.config.tenantId + '/oauth2/v2.0/token',
      { method: 'POST', body: form, redirect: 'error', signal }));
    const value = string(reply.access_token, 'Microsoft access token');
    const expires = Number(reply.expires_in);
    if (Number.isFinite(expires)) this.#tokens.set(resource, { value, expiry: Date.now() + (expires - 60) * 1000 });
    return value;
  }

  #folder() {
    return graph + '/v1.0/drives/' + encode(this.config.driveId) + '/items/' + encode(this.config.folderId);
  }

  async verify(signal: AbortSignal) {
    await this.#token(connector, signal);
    if (this.config.driveId) {
      const token = await this.#token(graph, signal);
      const folder = await apiJson('Microsoft Graph', await this.fetcher(this.#folder() + '?$select=id,folder',
        { headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal }));
      if (!folder.folder) throw new Error('Microsoft Graph did not identify the configured SharePoint folder.');
    }
  }

  async #authenticate(authorization: unknown, activity: Record<string, unknown>, signal: AbortSignal) {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) throw new WebhookError(401);
    const [head, payload, signature, extra] = authorization.slice(7).split('.');
    if (!head || !payload || !signature || extra !== undefined) throw new WebhookError(401);
    const header = jwtPart(head), claims = jwtPart(payload);
    const now = Date.now() / 1000;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || claims.iss !== connector ||
      claims.aud !== this.config.appId || typeof claims.exp !== 'number' || typeof claims.nbf !== 'number' ||
      claims.exp <= now - 300 || claims.nbf > now + 300 || activity.channelId !== 'msteams') throw new WebhookError(401);
    if (!this.#keyRefresh || this.#keyRefresh <= Date.now()) {
      const value = await apiJson('Microsoft Bot Connector', await this.fetcher(jwks, { signal, redirect: 'error' }));
      this.#keys = rows(value.keys);
      // Cache the public JWKS briefly, including a key miss, so a kid supplied by a caller cannot trigger requests per callback.
      this.#keyRefresh = Date.now() + 5 * 60_000;
    }
    const key = this.#keys.find(entry => entry.kid === header.kid);
    if (!key || key.kty !== 'RSA' || typeof key.n !== 'string' || typeof key.e !== 'string' ||
      !Array.isArray(key.endorsements) || !key.endorsements.includes('msteams')) throw new WebhookError(401);
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'RSA', n: key.n, e: key.e } });
    if (!verifySignature('RSA-SHA256', Buffer.from(head + '.' + payload), publicKey, Buffer.from(signature, 'base64url')))
      throw new WebhookError(401);
    if (typeof claims.serviceurl !== 'string' || typeof activity.serviceUrl !== 'string' ||
      claims.serviceurl.replace(/\/$/, '') !== activity.serviceUrl.replace(/\/$/, '')) throw new WebhookError(401);
    const tenant = fields(fields(activity.channelData).tenant).id ?? fields(activity.conversation).tenantId;
    if (typeof tenant !== 'string' || tenant.toLowerCase() !== this.config.tenantId) throw new WebhookError(403);
  }

  async incoming(activity: Record<string, unknown>, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    const from = fields(activity.from), conversation = fields(activity.conversation), bot = fields(activity.recipient);
    if (activity.type !== 'message' || from.role === 'bot' || from.id === bot.id) return;
    const { id } = activity;
    const chatId = conversation.id, senderId = from.aadObjectId ?? from.id;
    if (typeof id !== 'string' || !id || typeof chatId !== 'string' || !chatId || typeof senderId !== 'string' ||
      typeof bot.id !== 'string' || !bot.id) return;
    const base = connectorUrl(activity.serviceUrl);
    const chatType = conversation.conversationType === 'personal' ? 'direct' : conversation.conversationType === 'channel' ? 'channel' : 'group';
    const threadId = chatType === 'channel' ? typeof activity.replyToId === 'string' && activity.replyToId ? activity.replyToId :
      /;messageid=([^;]+)/i.exec(chatId)?.[1] ?? id : undefined;
    const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
    if (typeof activity.text === 'string' && activity.text) {
      let text = activity.text;
      for (const entity of rows(activity.entities)) {
        if (entity.type === 'mention' && fields(entity.mentioned).id === bot.id && typeof entity.text === 'string') text = text.replace(entity.text, '');
      }
      text = text.replace(/<\/?at>/gi, '').trim();
      if (text) parts.push({ kind: 'text', text });
    }
    for (const [index, file] of rows(activity.attachments).entries()) {
      const info = fields(file.content);
      const download = file.contentType === 'application/vnd.microsoft.teams.file.download.info';
      const inline = typeof file.contentType === 'string' && file.contentType.startsWith('image/') && typeof file.contentUrl === 'string';
      if (!download && !inline) continue;
      await collectFiles(files, parts, typeof file.name === 'string' ? file.name : 'Teams file', async () => {
        const url = attachmentUrl(download ? info.downloadUrl : file.contentUrl, 'Teams', download ? fileHosts : connectorHosts);
        const headers = download ? undefined : { Authorization: 'Bearer ' + await this.#token(connector, signal) };
        const response = await this.fetcher(url, { signal, redirect: 'error', headers });
        if (!response.ok) throw new ProviderFailure('Teams could not provide the original file.', response.status);
        return eventFile(typeof info.uniqueId === 'string' ? info.uniqueId : id + ':' + index, file.name ?? responseFilename(response),
          response.headers.get('content-type') ?? file.contentType, Buffer.from(await response.arrayBuffer()), 'teams-file');
      });
    }
    if (!parts.length && !files.length) return;
    const attributes = { chatId, senderId, chatType, ...(threadId && { threadId }) };
    const route = { chatId, serviceUrl: base, botId: bot.id, messageId: threadId ?? id };
    return { eventId: chatId + ':' + id, objectId: threadId ? chatId + ':' + threadId : chatId, senderId,
      occurredAtMs: providerTime(activity.timestamp), attributes, content: { data: { ...attributes, connectionId, messageId: id, replyTarget: route }, parts },
      ...(files.length && { files }) };
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    // A Teams activity is limited to approximately 100 KB; files arrive by URL.
    return runWebhook(this.config.port, 1024 * 1024, request, owner, signal, {
      events: async (headers, raw) => {
        const activity = fields(webhookJson(raw));
        await this.#authenticate(headers.authorization, activity, signal);
        const event = await this.incoming(activity, request.connectionId, signal);
        return event ? [event] : [];
      },
    });
  }

  async #store(part: Exclude<Message, { text: string }>, signal: AbortSignal) {
    if (!this.config.driveId) throw new ProviderFailure('Configure a SharePoint folder to deliver this file to Microsoft Teams.', 422);
    const headers = { Authorization: 'Bearer ' + await this.#token(graph, signal) };
    const path = this.#folder() + ':/' + encode(part.filename) + ':';
    if (!part.bytes.length) {
      const response = await this.fetcher(path + '/content?@microsoft.graph.conflictBehavior=rename',
        { method: 'PUT', headers: { ...headers, 'Content-Type': part.mimeType }, body: new Uint8Array(), signal, redirect: 'error' });
      return apiJson('Microsoft Graph', response);
    }
    const ticket = await apiJson('Microsoft Graph', await this.fetcher(path + '/createUploadSession',
      { ...jsonBody({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }, headers), signal }));
    const url = attachmentUrl(ticket.uploadUrl, 'Microsoft Graph', fileHosts);
    const length = part.bytes.length, chunkSize = 10 * 320 * 1024;
    for (let from = 0; from < length; from += chunkSize) {
      const end = Math.min(length, from + chunkSize);
      const upload = await this.fetcher(url, { method: 'PUT', signal, redirect: 'error',
        headers: { 'Content-Length': String(end - from), 'Content-Range': 'bytes ' + from + '-' + (end - 1) + '/' + length },
        body: new Uint8Array(part.bytes.subarray(from, end)) });
      const result = await apiJson('Microsoft Graph', upload);
      if (end === length && (upload.status === 200 || upload.status === 201)) return result;
      if (upload.status !== 202) break;
    }
    throw new Error('Microsoft Graph did not finish storing the original file.');
  }

  async outbound(raw: unknown) {
    const target = record(raw), chatId = string(target.chatId, 'Teams conversation'), botId = string(target.botId, 'Teams bot ID');
    const base = connectorUrl(target.serviceUrl);
    const replyToId = typeof target.messageId === 'string' && target.messageId ? target.messageId : undefined;
    const endpoint = base + '/v3/conversations/' + encode(chatId) + '/activities' + (replyToId ? '/' + encode(replyToId) : '');
    return {
      prepare: async (part: Message, signal: AbortSignal) => {
        if ('text' in part) return { text: part.text, textFormat: 'plain' };
        const item = await this.#store(part, signal);
        const url = attachmentUrl(item.webUrl, 'Microsoft Graph', fileHosts);
        return { text: '[' + markdownLabel(part.filename) + '](<' + url.href + '>)', textFormat: 'markdown' };
      },
      send: async (part: Record<string, unknown>, _operation: string, _index: number, signal: AbortSignal) => {
        const token = await prepareDispatch(() => this.#token(connector, signal));
        const result = await apiJson('Teams', await this.fetcher(endpoint, { ...jsonBody({ ...part, type: 'message', from: { id: botId },
          conversation: { id: chatId }, ...(replyToId && { replyToId }) }, { Authorization: 'Bearer ' + token }), signal }));
        return string(result.id, 'Teams message receipt');
      },
    };
  }
}
