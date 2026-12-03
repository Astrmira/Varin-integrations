import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, string } from '../../../shared/host.js';
import { ProviderFailure, type Message } from '../../../shared/message-delivery.js';
import type { BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { apiJson, attachmentUrl, collectFiles, eventFile, fields, jsonBody, trustedUrl, withSocket } from '../../../shared/provider-network.js';

type Config = { botToken: string; appToken: string };
const domains = ['slack.com', 'slack-files.com', 'slack-edge.com'];
const text = (s: string) => s.replace(/&(?:amp|lt|gt);/g, item => item === '&amp;' ? '&' : item === '&lt;' ? '<' : '>');

function occurredAt(ts: string) {
  if (!/^\d+(?:\.\d+)?$/.test(ts)) return 0;
  const ms = Math.trunc(Number(ts) * 1000);
  return Number.isSafeInteger(ms) ? ms : 0;
}

export class SlackClient implements BotClient {
  constructor(private readonly config: Config, private readonly fetcher: typeof fetch = fetch) {}

  async #call(method: string, args: Record<string, unknown>, signal: AbortSignal, token = this.config.botToken) {
    const headers = { Authorization: 'Bearer ' + token };
    const request: RequestInit = method === 'apps.connections.open' ? { method: 'POST', headers, redirect: 'error' } : jsonBody(args, headers);
    const body = await apiJson('Slack', await this.fetcher('https://slack.com/api/' + method, { ...request, signal }));
    if (body.ok !== true) {
      const code = typeof body.error === 'string' ? body.error : undefined;
      const unknown = !code || ['internal_error', 'fatal_error', 'request_timeout', 'service_unavailable'].includes(code);
      throw new ProviderFailure('Slack declined the request or did not confirm its result. Check access to this workspace and conversation.', 200, code, !unknown);
    }
    return body;
  }

  async #socket(signal: AbortSignal) {
    const result = await this.#call('apps.connections.open', {}, signal, this.config.appToken);
    return trustedUrl(string(result.url, 'Slack Socket Mode URL'), 'wss:', domains);
  }

  async #identity(signal: AbortSignal) {
    const bot = await this.#call('auth.test', {}, signal);
    return { team: string(bot.team_id, 'Slack workspace ID'), bot: string(bot.bot_id, 'Slack bot ID') };
  }

  async verify(signal: AbortSignal) {
    const [{ team, bot }] = await Promise.all([this.#identity(signal), this.#socket(signal)]);
    return `${team}:${bot}`;
  }

  async incoming(event: Record<string, unknown>, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    if (event.type !== 'message' && event.type !== 'app_mention' || event.bot_id || !event.user ||
      event.subtype !== undefined && !['file_share', 'thread_broadcast'].includes(String(event.subtype))) return;
    const chatId = string(event.channel, 'Slack conversation'), senderId = string(event.user, 'Slack sender'), ts = string(event.ts, 'Slack message');
    const threadId = typeof event.thread_ts === 'string' && event.thread_ts ? event.thread_ts : ts;
    const chatType = chatId.startsWith('D') ? 'direct' : typeof event.channel_type === 'string' ? event.channel_type : 'channel';
    const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
    if (typeof event.text === 'string' && event.text) parts.push({ kind: 'text', text: text(event.text) });
    for (const file of Array.isArray(event.files) ? event.files.map(fields) : []) {
      const id = string(file.id, 'Slack file ID');
      if (files.some(item => item.fileId === id)) continue;
      await collectFiles(files, parts, typeof file.name === 'string' ? file.name : 'Slack file', async () => {
        const access = file.url_private_download || file.url_private ? file : fields((await this.#call('files.info', { file: id }, signal)).file);
        const url = attachmentUrl(access.url_private_download ?? access.url_private, 'Slack', ['slack.com', 'slack-files.com']);
        const response = await this.fetcher(url, { redirect: 'error', signal, headers: { Authorization: 'Bearer ' + this.config.botToken } });
        if (!response.ok) throw new ProviderFailure('Slack could not provide the original file.', response.status);
        return eventFile(id, access.name ?? file.name, access.mimetype ?? response.headers.get('content-type'), Buffer.from(await response.arrayBuffer()), 'slack-file');
      });
    }
    if (!parts.length && !files.length) return;
    const attributes = { chatId, senderId, chatType, threadId };
    return { eventId: `${chatId}:${ts}`, objectId: `${chatId}:${threadId}`, senderId, occurredAtMs: occurredAt(ts), attributes,
      content: { data: { ...attributes, connectionId, messageId: ts, replyTarget: { chatId, threadId } }, parts }, ...(files.length && { files }) };
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    const [profile, url] = await Promise.all([this.#identity(signal), this.#socket(signal)]);
    let cursor = request.cursor, tail = Promise.resolve();
    try {
      await withSocket(url, signal, (frame, session) => {
        if (frame.type === 'disconnect') { session.close(new Error('Slack requested a Socket Mode reconnect.')); return; }
        if (frame.type === 'hello') {
          tail = tail.then(async () => {
            const receipt = await owner.submit({ expectedCursor: cursor, nextCursor: cursor, coverage: { kind: 'from', fromMs: Date.now() }, events: [] });
            cursor = receipt.cursor;
          }).catch(error => session.close(error));
          return;
        }
        if (typeof frame.envelope_id !== 'string') return;
        const envelopeId = frame.envelope_id;
        tail = tail.then(async () => {
          session.signal.throwIfAborted();
          const payload = fields(frame.payload);
          if (frame.type === 'events_api' && payload.team_id === profile.team) {
            const event = await this.incoming(fields(payload.event), request.connectionId, session.signal);
            if (event) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: event.eventId, events: [event] })).cursor;
          }
          session.send({ envelope_id: envelopeId });
        }).catch(error => session.close(error));
      });
    } finally { await tail; }
  }

  async outbound(raw: unknown) {
    const target = record(raw);
    const channel = string(target.chatId, 'Slack conversation');
    const thread = typeof target.threadId === 'string' && target.threadId ? target.threadId : undefined;
    return {
      prepare: async (part: Message, signal: AbortSignal): Promise<Record<string, unknown>> => {
        if ('text' in part) return { text: part.text };
        const ticket = await this.#call('files.getUploadURLExternal', { filename: part.filename, length: part.bytes.length }, signal);
        const url = attachmentUrl(ticket.upload_url, 'Slack', domains);
        const upload = await this.fetcher(url, { method: 'POST', redirect: 'error', signal,
          headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(part.bytes) });
        if (!upload.ok) throw new ProviderFailure('Slack could not store the original file.', upload.status);
        return { fileId: string(ticket.file_id, 'Slack file ID'), title: part.filename };
      },
      send: async (part: Record<string, unknown>, _operation: string, _index: number, signal: AbortSignal) => {
        const threadArgs = thread ? { thread_ts: thread } : {};
        if (typeof part.text === 'string') {
          const result = await this.#call('chat.postMessage', { channel, text: part.text, mrkdwn: false,
            unfurl_links: false, unfurl_media: false, ...threadArgs }, signal);
          return string(result.ts, 'Slack message receipt');
        }
        const result = await this.#call('files.completeUploadExternal', { channel_id: channel, files: [{ id: part.fileId, title: part.title }],
          ...threadArgs }, signal);
        const files = Array.isArray(result.files) ? result.files.map(fields) : [];
        return string(files.find(item => item.id === part.fileId)?.id, 'Slack shared file receipt');
      },
    };
  }
}
