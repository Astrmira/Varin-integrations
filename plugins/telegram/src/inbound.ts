import type { JsonObject, VarinEventBatch, VarinEventReceipt } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, safeFilename } from '../../../shared/host.js';
import { ProviderFailure } from '../../../shared/message-delivery.js';
import { numberId, type TelegramClient } from './provider.js';

const retention = 24 * 60 * 60 * 1000;
const media = [
  ['document', 'application/octet-stream'], ['audio', 'audio/mpeg'], ['voice', 'audio/ogg'], ['video', 'video/mp4'],
  ['video_note', 'video/mp4'], ['animation', 'video/mp4'], ['photo', 'image/jpeg'], ['sticker', 'image/webp'],
] as const;

export async function incoming(update: Record<string, unknown>, connectionId: string, client: Pick<TelegramClient, 'download'>,
  signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
  if (!update.message) return;
  const raw = record(update.message);
  if (raw.sender_chat || !raw.from || record(raw.from).is_bot === true) return; // Telegram provides no human principal for sender_chat.
  const chat = record(raw.chat), chatType = chat.type;
  if (chatType !== 'private' && chatType !== 'group' && chatType !== 'supergroup') return;
  const chatId = String(numberId(chat.id, 'chat ID', false)), senderId = String(numberId(record(raw.from).id, 'sender ID'));
  const id = numberId(raw.message_id, 'message ID'), occurredAtMs = numberId(raw.date, 'message time') * 1000;
  const topicId = raw.message_thread_id === undefined ? undefined : numberId(raw.message_thread_id, 'topic ID');
  const text = typeof raw.text === 'string' ? raw.text : typeof raw.caption === 'string' ? raw.caption : '';
  const parts: { kind: 'text'; text: string }[] = text ? [{ kind: 'text', text }] : [];
  const files: VarinEventFile[] = [];
  for (const [field, defaultMime] of media) {
    const entry = field === 'photo' && Array.isArray(raw.photo) ? raw.photo.at(-1) : raw[field];
    if (!entry || field === 'document' && raw.animation) continue; // An animation also carries a legacy document field.
    const file = record(entry);
    const fallback = `telegram-${field}.${defaultMime.split('/')[1]}`;
    try {
      const original = await client.download(file, signal);
      const mime = typeof file.mime_type === 'string' ? file.mime_type : original.mime;
      files.push({ fileId: String(file.file_unique_id ?? file.file_id), filename: safeFilename(file.file_name, safeFilename(original.filename, fallback)),
        mimeType: mime && /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(mime) ? mime : defaultMime, bytesBase64: original.bytes.toString('base64') });
    } catch (error) {
      if (!(error instanceof ProviderFailure) || ![400, 403, 404, 413].includes(error.status)) throw error;
      parts.push({ kind: 'text', text: `Telegram could not provide ${safeFilename(file.file_name, fallback)}. ${error.message}` });
    }
  }
  if (!parts.length && !files.length) return;
  const attributes: JsonObject = { chatId, senderId, chatType, ...(topicId !== undefined && { topicId }) };
  return { eventId: String(numberId(update.update_id, 'update ID')), objectId: topicId === undefined ? chatId : `${chatId}:${topicId}`, senderId, occurredAtMs,
    attributes, content: { data: { ...attributes, connectionId, replyTarget: { chatId, messageId: id, ...(topicId !== undefined && { topicId }) } }, parts },
    ...(files.length && { files }) };
}

type Receiver = { submit(batch: VarinEventBatch): Promise<VarinEventReceipt> };
type Cursor = { offset?: number; observedAt: number; fromMs: number };

export async function receiveTelegram(initial: string | null, connectionId: string, client: Pick<TelegramClient, 'updates' | 'download'>,
  owner: Receiver, signal: AbortSignal, now = Date.now) {
  let cursor = initial;
  const startedAt = now();
  const saved = initial ? JSON.parse(initial) as Cursor : undefined;
  let offset = saved && startedAt - saved.observedAt < retention ? saved.offset : undefined;
  const fromMs = saved && startedAt - saved.observedAt < retention ? saved.fromMs : startedAt;
  let ready = false;
  while (!signal.aborted) {
    const updates = await client.updates(offset, signal);
    const observedAt = now();
    if (!ready || offset !== undefined && !updates.length) {
      if (!updates.length) offset = undefined; // The preceding poll confirmed that offset; omit it during long idle periods.
      const next = JSON.stringify({ offset, observedAt, fromMs });
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: next, coverage: { kind: 'from', fromMs }, events: [] })).cursor;
      ready = true;
    }
    for (const update of updates) {
      const event = await incoming(update, connectionId, client, signal);
      offset = numberId(update.update_id, 'update ID') + 1;
      const next = JSON.stringify({ offset, observedAt, fromMs });
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: next, events: event ? [event] : [] })).cursor;
    }
  }
}
