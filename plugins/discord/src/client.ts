import { createHash } from 'node:crypto';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, string } from '../../../shared/host.js';
import { type Message } from '../../../shared/message-delivery.js';
import type { BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { apiJson, attachmentUrl, collectFiles, downloadFile, eventFile, fields, jsonBody, providerTime, SocketClosed, trustedUrl, withSocket } from '../../../shared/provider-network.js';

const api = 'https://discord.com/api/v10';
const gatewayHosts = ['discord.gg', 'discord.com', 'discord.media'];
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
type Session = { id: string; gateway: string; sequence: number };

export class DiscordClient implements BotClient {
  constructor(private readonly token: string, private readonly fetcher: typeof fetch = fetch) {}

  async #call(path: string, signal: AbortSignal, body?: Record<string, unknown> | FormData) {
    const headers = { Authorization: 'Bot ' + this.token };
    const request: RequestInit = body instanceof FormData ? { method: 'POST', body, headers, redirect: 'error' }
      : body ? jsonBody(body, headers) : { headers, redirect: 'error' };
    return apiJson('Discord', await this.fetcher(api + path, { ...request, signal }));
  }

  async verify(signal: AbortSignal) {
    const [bot] = await Promise.all([this.#call('/users/@me', signal), this.#call('/gateway/bot', signal)]);
    if (bot.bot !== true) throw new Error('Use a Discord bot token from the Developer Portal.');
    return string(bot.id, 'Discord bot identity');
  }

  async incoming(message: Record<string, unknown>, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    const author = fields(message.author);
    if (author.bot || message.webhook_id || !author.id || message.type !== undefined && ![0, 19, 20].includes(Number(message.type))) return;
    const messageId = string(message.id, 'Discord message'), chatId = string(message.channel_id, 'Discord conversation');
    const senderId = string(author.id, 'Discord sender');
    const chatType = message.guild_id ? 'server' : 'direct';
    const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
    if (typeof message.content === 'string' && message.content) parts.push({ kind: 'text', text: message.content });
    for (const file of Array.isArray(message.attachments) ? message.attachments.map(fields) : []) {
      const id = string(file.id, 'Discord attachment');
      if (files.some(item => item.fileId === id)) continue;
      await collectFiles(files, parts, typeof file.filename === 'string' ? file.filename : 'Discord file', async () => {
        const url = attachmentUrl(file.url, 'Discord', ['discordapp.com', 'discordapp.net', 'discord.com', 'discord.media']);
        const asset = await downloadFile('Discord', url, signal, this.fetcher);
        return eventFile(id, file.filename ?? asset.filename, file.content_type ?? asset.mime, asset.bytes, 'discord-file');
      });
    }
    if (!parts.length && !files.length) return;
    const attributes = { chatId, senderId, chatType };
    return { eventId: messageId, objectId: chatId, senderId, occurredAtMs: providerTime(message.timestamp), attributes,
      content: { data: { ...attributes, connectionId, messageId, replyTarget: { chatId, messageId } }, parts }, ...(files.length && { files }) };
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    let cursor = request.cursor, saved = cursor ? JSON.parse(cursor) as Session : undefined;
    const endpoint = saved?.gateway ?? string((await this.#call('/gateway/bot', signal)).url, 'Discord Gateway');
    const address = trustedUrl(endpoint, 'wss:', gatewayHosts);
    address.searchParams.set('v', '10');
    address.searchParams.set('encoding', 'json');
    let tail = Promise.resolve(), heartbeat: ReturnType<typeof setInterval> | undefined, greeting: ReturnType<typeof setTimeout> | undefined;
    let waiting = false, reset = false, seq = saved?.sequence ?? null;
    try {
      await withSocket(address, signal, (frame, socket) => {
        const body = fields(frame.d);
        const beat = () => {
          if (waiting) { socket.close(new Error('Discord did not acknowledge the Gateway heartbeat.')); return; }
          try { socket.send({ op: 1, d: seq }); waiting = true; } catch (error) { socket.close(error); }
        };
        if (frame.op === 10) {
          if (greeting) clearTimeout(greeting);
          if (!integer(body.heartbeat_interval) || body.heartbeat_interval < 1) throw new Error('Invalid Discord Gateway heartbeat.');
          socket.send(saved ? { op: 6, d: { token: this.token, session_id: saved.id, seq: saved.sequence } }
            : { op: 2, d: { token: this.token, intents: 1 | 1 << 9 | 1 << 12 | 1 << 15,
              properties: { os: process.platform, browser: 'Varin', device: 'Varin' } } });
          if (heartbeat) clearInterval(heartbeat);
          heartbeat = setInterval(beat, body.heartbeat_interval);
          return;
        }
        if (frame.op === 11) { waiting = false; return; }
        if (frame.op === 1) { waiting = false; beat(); return; }
        if (frame.op === 7 || frame.op === 9) {
          reset = frame.op === 9 && frame.d !== true;
          socket.close(new Error('Discord requested a Gateway reconnect.'));
          return;
        }
        if (frame.op !== 0 || !integer(frame.s)) return;
        const sequence = frame.s;
        seq = sequence;
        tail = tail.then(async () => {
          socket.signal.throwIfAborted();
          if (frame.t === 'READY') {
            saved = { id: string(body.session_id, 'Discord session'), gateway: trustedUrl(string(body.resume_gateway_url, 'Discord resume gateway'), 'wss:', gatewayHosts).href,
              sequence };
            cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(saved), coverage: { kind: 'from', fromMs: Date.now() }, events: [] })).cursor;
            return;
          }
          if (!saved || sequence <= saved.sequence) return;
          const event = frame.t === 'MESSAGE_CREATE' ? await this.incoming(body, request.connectionId, socket.signal) : undefined;
          const next = { ...saved, sequence };
          cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(next), events: event ? [event] : [] })).cursor;
          saved = next;
        }).catch(error => socket.close(error));
      }, socket => {
        greeting = setTimeout(() => socket.close(new Error('Discord Gateway did not send its greeting.')), 30_000);
      });
    } catch (error) {
      await tail;
      if (cursor && !signal.aborted && (reset || error instanceof SocketClosed && [4007, 4009].includes(error.code))) {
        await owner.submit({ expectedCursor: cursor, nextCursor: null, coverage: { kind: 'from', fromMs: Date.now() }, events: [] });
      }
      throw error;
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      if (greeting) clearTimeout(greeting);
      await tail;
    }
  }

  async outbound(raw: unknown) {
    const target = record(raw);
    const chatId = string(target.chatId, 'Discord channel');
    const reply = typeof target.messageId === 'string' && target.messageId ? { message_reference: { message_id: target.messageId, fail_if_not_exists: true } } : {};
    return {
      prepare: async (part: Message): Promise<Record<string, unknown>> => {
        if ('text' in part) return { content: part.text };
        const file = new Blob([new Uint8Array(part.bytes)], { type: part.mimeType });
        return { file, filename: part.filename };
      },
      send: async (part: Record<string, unknown>, operation: string, index: number, signal: AbortSignal) => {
        const nonce = createHash('sha256').update(JSON.stringify([operation, index])).digest('hex').slice(0, 24);
        const payload = { ...reply, allowed_mentions: { parse: [], replied_user: false }, nonce, enforce_nonce: true };
        let body: FormData | Record<string, unknown>;
        if (part.file instanceof Blob) {
          const form = new FormData(), filename = string(part.filename, 'Discord filename');
          form.set('files[0]', part.file, filename);
          form.set('payload_json', JSON.stringify({ ...payload, attachments: [{ id: 0, filename }] }));
          body = form;
        } else body = { ...payload, content: part.content };
        return string((await this.#call(`/channels/${encodeURIComponent(chatId)}/messages`, signal, body)).id, 'Discord message receipt');
      },
    };
  }
}
