import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import type { BotClient } from '../../../shared/bot-host.js';
import type { EventSink } from '../../../shared/event-source.js';
import { record, string } from '../../../shared/host.js';
import type { Message } from '../../../shared/message-delivery.js';
import { apiJson, collectFiles, downloadFile, eventFile, fields, jsonBody, providerTime, withSocket } from '../../../shared/provider-network.js';

type Config = { base: string; account: string };

export class SignalClient implements BotClient {
  constructor(private readonly config: Config, private readonly fetcher: typeof fetch = fetch) {}

  async verify(signal: AbortSignal) {
    const response = await this.fetcher(this.config.base + '/v1/accounts', { redirect: 'error', signal });
    if (!response.ok) throw new Error('Could not check the Signal bridge accounts.');
    const accounts = await response.json();
    if (!Array.isArray(accounts) || !accounts.some(value => {
      const row = fields(value);
      return [row.number, row.aci].includes(this.config.account);
    })) throw new Error('Link the selected account to the Signal bridge first.');
  }

  async incoming(envelope: Record<string, unknown>, connectionId: string, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    const message = fields(envelope.dataMessage);
    if (!Object.keys(message).length || envelope.sourceNumber === this.config.account || envelope.sourceUuid === this.config.account) return;
    const source = envelope.sourceUuid ?? envelope.sourceNumber ?? envelope.source;
    const senderId = string(source, 'Signal sender'), time = providerTime(message.timestamp ?? envelope.timestamp);
    if (!time) return;
    const group = fields(message.groupInfo).groupId;
    const chatType = typeof group === 'string' && group ? 'group' : 'direct';
    const chatId = chatType === 'group' ? 'group.' + Buffer.from(String(group)).toString('base64') : senderId;
    const attributes = { chatId, senderId, chatType };
    const eventId = `${chatId}:${senderId}:${time}`;
    const parts: Array<{ kind: 'text'; text: string }> = [], files: VarinEventFile[] = [];
    if (typeof message.message === 'string' && message.message) parts.push({ kind: 'text', text: message.message });
    if (message.viewOnce || message.isViewOnce) return;
    for (const attachment of Array.isArray(message.attachments) ? message.attachments.map(fields) : []) {
      const id = string(attachment.id, 'Signal attachment ID');
      if (files.some(file => file.fileId === id)) continue;
      await collectFiles(files, parts, typeof attachment.filename === 'string' ? attachment.filename : 'Signal attachment', async () => {
        const media = await downloadFile('Signal', new URL(`${this.config.base}/v1/attachments/${encodeURIComponent(id)}`), signal, this.fetcher);
        return eventFile(id, attachment.filename ?? media.filename, attachment.contentType ?? media.mime, media.bytes, 'signal-file');
      });
    }
    if (!parts.length && !files.length) return;
    return { eventId, objectId: chatId, senderId, occurredAtMs: time, attributes, content: {
      data: { ...attributes, connectionId, replyTarget: { chatId, chatType } }, parts,
    }, ...(files.length && { files }) };
  }

  async receive(request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal) {
    const url = new URL(`${this.config.base}/v1/receive/${encodeURIComponent(this.config.account)}`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let cursor = request.cursor, tail = Promise.resolve();
    try {
      await withSocket(url, signal, (raw, socket) => {
        tail = tail.then(async () => {
          socket.signal.throwIfAborted();
          const envelope = fields(raw.envelope ?? fields(raw.params).envelope ?? fields(fields(raw.params).result).envelope);
          const event = await this.incoming(envelope, request.connectionId, socket.signal);
          if (event) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: event.eventId, events: [event] })).cursor;
        }).catch(error => socket.close(error));
      }, socket => {
        tail = owner.submit({ expectedCursor: cursor, nextCursor: cursor, coverage: { kind: 'from', fromMs: Date.now() }, events: [] })
          .then(receipt => { cursor = receipt.cursor; }).catch(error => socket.close(error));
      });
    } finally { await tail; }
  }

  async outbound(raw: unknown) {
    const target = record(raw), chatId = string(target.chatId, 'Signal destination');
    if (target.chatType !== 'direct' && target.chatType !== 'group' || (target.chatType === 'group') !== chatId.startsWith('group.'))
      throw new Error('Use the original Signal reply target.');
    return {
      prepare: async (part: Message): Promise<Record<string, unknown>> => 'text' in part ? { message: part.text } : {
        base64_attachments: [`data:${part.mimeType};filename=${part.filename.replace(/[;,]/g, '_')};base64,${part.bytes.toString('base64')}`],
        message: '',
      },
      send: async (part: Record<string, unknown>, _operation: string, _index: number, signal: AbortSignal) => {
        const response = await this.fetcher(this.config.base + '/v2/send', {
          ...jsonBody({ ...part, number: this.config.account, recipients: [chatId], text_mode: 'normal' }), signal,
        });
        const body = await apiJson('Signal bridge', response);
        return typeof body.timestamp === 'number' ? String(body.timestamp) : string(body.timestamp, 'Signal delivery receipt');
      },
    };
  }
}
