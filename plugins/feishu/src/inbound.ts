import { EventDispatcher, LoggerLevel, WSClient } from '@larksuiteoapi/node-sdk';
import { eventReceiver, type VarinIncomingEvent, type VarinEventReceiveRequest, type VarinEventFile, type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import type { JsonObject, OutputPart, IncomingMedia } from '@varin/extension-contract';
import { record, safeFilename, string } from '../../../shared/host.js';
import { FeishuClient, FeishuError } from './provider.js';

type FileSelection = { key: string; kind: 'image' | 'file'; filename: string };
const quiet = { error() {}, warn() {}, info() {}, debug() {}, trace() {} };
const asRecord = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function fields(content: unknown, type: string) {
  const data = typeof content === 'string' ? record(JSON.parse(content)) : record(content);
  const resources = new Map<string, FileSelection>();
  const add = (kind: FileSelection['kind'], rawKey: unknown, name?: unknown) => {
    if (typeof rawKey === 'string' && rawKey && !resources.has(rawKey)) {
      const suffix = kind === 'image' ? 'png' : type === 'audio' ? 'opus' : type === 'media' ? 'mp4' : 'bin';
      resources.set(rawKey, { key: rawKey, kind, filename: safeFilename(name, `feishu-${kind}.${suffix}`) });
    }
  };
  let message = '';
  if (type === 'post') {
    const post = Array.isArray(data.content) ? data : Object.values(data).map(asRecord).find(value => Array.isArray(value?.content));
    message = (post && [post.title, ...(Array.isArray(post.content) ? post.content : []).map(row => Array.isArray(row) ? row.map(value => {
      const part = asRecord(value);
      if (!part) return '';
      if (part.tag === 'img') add('image', part.image_key);
      if (part.tag === 'media') add('file', part.file_key ?? part.media_key);
      return typeof part.text === 'string' ? part.text : typeof part.href === 'string' ? part.href : '';
    }).join('') : '')].filter(value => typeof value === 'string' && value).join('\n')) || '';
  } else if (type === 'text') {
    message = typeof data.text === 'string' ? data.text : '';
  } else {
    if (type === 'image') add('image', data.image_key, data.file_name);
    if (['file', 'audio', 'media'].includes(type)) add('file', data.file_key, data.file_name);
  }
  return { message, resources: [...resources.values()] };
}

export async function incomingMessage(raw: unknown, connectionId: string, client: Pick<FeishuClient, 'resource'>,
  signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
  const payload = record(raw);
  const event = asRecord(payload.event) ?? payload; // SDK dispatch projects the inner event and header together.
  const sender = record(event.sender);
  if (sender.sender_type !== 'user') return;
  const senderId = string(record(sender.sender_id).open_id, 'Feishu sender');
  const message = record(event.message);
  const messageId = string(message.message_id, 'Feishu message');
  const chatId = string(message.chat_id, 'Feishu chat');
  const chatType = string(message.chat_type, 'Feishu chat type');
  if (chatType !== 'p2p' && chatType !== 'group') return;
  const occurredAtMs = Number(message.create_time);
  if (!Number.isSafeInteger(occurredAtMs) || occurredAtMs <= 0) throw new Error('Feishu message has no original timestamp.');
  const messageType = string(message.message_type, 'Feishu message type');
  const topicId = typeof message.thread_id === 'string' && message.thread_id ? message.thread_id : undefined;
  const attributes: JsonObject = { chatId, senderId, chatType, messageType, ...(topicId && { topicId }) };
  const { message: text, resources } = fields(message.content, messageType);
  const parts: OutputPart<IncomingMedia>[] = text ? [{ kind: 'text', text }] : [];
  const files: VarinEventFile[] = [];
  for (const asset of resources) {
    try {
      const file = await client.resource(messageId, asset.key, asset.kind, signal);
      const mime = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/u.test(file.mime) ? file.mime : 'application/octet-stream';
      if (asset.kind === 'image' && /^image\/(png|jpeg|gif|webp)$/i.test(mime)) {
        parts.push({ kind: 'media', media: { media_type: mime, data_base64: file.bytes.toString('base64') } });
      } else {
        files.push({ fileId: asset.key, filename: asset.filename, mimeType: mime, bytesBase64: file.bytes.toString('base64') });
      }
    } catch (error) {
      if (!(error instanceof FeishuError) || ![403, 404].includes(error.status)) throw error;
      parts.push({ kind: 'text', text: `Feishu could not provide the original ${asset.filename}. Ask the sender to resend it or check the bot’s resource access.` });
    }
  }
  if (!parts.length && !files.length) parts.push({ kind: 'text', text: `Feishu received a ${messageType} message with no readable text or file.` });
  return { eventId: messageId, objectId: topicId ?? chatId, senderId, occurredAtMs, attributes,
    content: { data: { connectionId, messageId, chatId, senderId, ...(topicId && { topicId }),
      replyTarget: { replyTo: messageId, ...(topicId && { inThread: true }) } }, parts }, ...(files.length ? { files } : {}) };
}

export async function receiveFeishu(request: VarinEventReceiveRequest, client: FeishuClient, call: VarinHostServiceInvocationContext) {
  const owner = eventReceiver(call.capabilities);
  call.signal.throwIfAborted();
  const lifetime = new AbortController();
  const signal = AbortSignal.any([call.signal, lifetime.signal]);
  let cursor = request.cursor;
  let ordered = Promise.resolve();
  const inFlight = new Map<string, Promise<void>>();
  const boundary = (work: () => Promise<void>) => {
    const next = ordered.then(work);
    ordered = next.catch(() => {});
    return next;
  };
  const done = Promise.withResolvers<void>();
  const coverage = () => {
    const fromMs = Date.now();
    void boundary(async () => {
      const receipt = await owner.submit({ expectedCursor: cursor, nextCursor: cursor, coverage: { kind: 'from', fromMs }, events: [] });
      cursor = receipt.cursor;
    }).catch(done.reject);
  };
  const connection = new WSClient({ appId: client.config.appId, appSecret: client.config.appSecret, domain: client.domain,
    logger: quiet, loggerLevel: LoggerLevel.error, onReady: coverage, onReconnected: coverage,
    onError: () => done.reject(new Error('Feishu long connection failed. Check the app’s event subscription and Host connectivity.')) });
  const dispatcher = new EventDispatcher({ logger: quiet }).register({ 'im.message.receive_v1': async raw => {
    const envelope = record(raw);
    const messageId = string(record((asRecord(envelope.event) ?? envelope).message).message_id, 'Feishu message');
    const earlier = inFlight.get(messageId);
    if (earlier) return earlier;
    const delivery = (async () => {
      // Media downloads run independently. Only the short Native cursor transaction is serialized.
      const event = await incomingMessage(raw, request.connectionId, client, signal);
      if (!event) return;
      await boundary(async () => {
        const receipt = await owner.submit({ expectedCursor: cursor, nextCursor: event.eventId, events: [event] });
        cursor = receipt.cursor;
      });
    })().finally(() => inFlight.delete(messageId));
    inFlight.set(messageId, delivery);
    await delivery; // The SDK acknowledges the event only after this handler returns.
  } });
  const stop = () => { connection.close({ force: true }); done.resolve(); };
  call.signal.addEventListener('abort', stop, { once: true });
  try {
    call.signal.throwIfAborted();
    void connection.start({ eventDispatcher: dispatcher }).catch(() => {
      done.reject(new Error('Could not start the Feishu long connection.'));
    });
    await done.promise;
  } finally {
    lifetime.abort();
    call.signal.removeEventListener('abort', stop);
    connection.close({ force: true });
    await Promise.allSettled([...inFlight.values(), ordered]);
  }
}
