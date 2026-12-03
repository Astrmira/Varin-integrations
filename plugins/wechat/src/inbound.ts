import type { VarinEventBatch, VarinEventReceipt } from '@varin/extension-contract';
import type { VarinEventFile, VarinIncomingEvent } from '@varin/extension-sdk';
import { record, safeFilename } from '../../../shared/host.js';
import { WeChatError, type WeChatClient } from './ilink.js';
import { sealReply } from './reply.js';

const assets = {
  2: { field: 'image_item', name: 'wechat-image.bin', mime: 'application/octet-stream' },
  3: { field: 'voice_item', name: 'wechat-voice.bin', mime: 'application/octet-stream' },
  4: { field: 'file_item', name: 'wechat-file.bin', mime: 'application/octet-stream' },
  5: { field: 'video_item', name: 'wechat-video.mp4', mime: 'video/mp4' },
} as const;

const voiceCodecs: Record<number, [string, string]> = {
  1: ['pcm', 'audio/pcm'], 2: ['adpcm', 'audio/adpcm'], 4: ['speex', 'audio/speex'], 5: ['amr', 'audio/amr'],
  6: ['silk', 'audio/silk'], 7: ['mp3', 'audio/mpeg'], 8: ['ogg', 'audio/ogg'],
};

function imageFormat(bytes: Buffer): [string, string] | undefined {
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return ['jpg', 'image/jpeg'];
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return ['png', 'image/png'];
  if (['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) return ['gif', 'image/gif'];
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return ['webp', 'image/webp'];
  return undefined;
}

const id = (value: unknown) => typeof value === 'string' && value.trim() ? value : typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;

function ownerMessage(raw: Record<string, unknown>, peerId: string) {
  return raw.from_user_id === peerId && !raw.group_id && raw.message_type === 1 && (raw.message_state === undefined || raw.message_state === 2);
}

export async function incoming(raw: Record<string, unknown>, connectionId: string, client: Pick<WeChatClient, 'bot' | 'download'>,
  signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
  const peerId = client.bot.peerId;
  if (!ownerMessage(raw, peerId)) return;
  const items = Array.isArray(raw.item_list) ? raw.item_list.map(record) : [];
  const eventId = id(raw.message_id) ?? items.map(item => id(item.msg_id)).find(Boolean) ?? id(raw.client_id) ?? id(raw.seq);
  const occurredAtMs = raw.create_time_ms;
  if (!eventId || typeof occurredAtMs !== 'number' || !Number.isSafeInteger(occurredAtMs) || occurredAtMs < 1) return;
  const parts: Array<{ kind: 'text'; text: string }> = [];
  const files: VarinEventFile[] = [];
  for (const [index, item] of items.entries()) {
    if (item.type === 1 && item.text_item) {
      const body = record(item.text_item).text;
      if (typeof body === 'string' && body) parts.push({ kind: 'text', text: body });
      continue;
    }
    const asset = assets[item.type as keyof typeof assets];
    if (!asset || !item[asset.field]) continue;
    const value = record(item[asset.field]);
    if (item.type === 3 && typeof value.text === 'string' && value.text) parts.push({ kind: 'text', text: value.text });
    if (!value.media && item.type === 3 && typeof value.text === 'string' && value.text) continue;
    const filename = safeFilename(value.file_name, asset.name);
    try {
      const bytes = await client.download(value, item.type === 2, signal);
      if (item.type === 4 && /^\d+$/.test(String(value.len)) && bytes.length !== Number(value.len))
        throw new WeChatError('WeChat returned an incomplete original file.', 422);
      const format = item.type === 2 ? imageFormat(bytes) : item.type === 3 && typeof value.encode_type === 'number' ? voiceCodecs[value.encode_type] : undefined;
      files.push({ fileId: id(item.msg_id) ?? String(index), filename: format ? filename.replace(/\.bin$/, '.' + format[0]) : filename,
        mimeType: format?.[1] ?? asset.mime, bytesBase64: bytes.toString('base64') });
    } catch (error) {
      if (!(error instanceof WeChatError) || ![400, 403, 404, 410, 422].includes(error.status)) throw error;
      parts.push({ kind: 'text', text: `WeChat could not provide ${filename}. ${error.message}` });
    }
  }
  if (!parts.length && !files.length) return;
  const replyTarget = typeof raw.context_token === 'string' && raw.context_token
    ? { peerId, replyTicket: sealReply(raw.context_token, eventId, client.bot) } : null;
  return { eventId, objectId: peerId, senderId: peerId, occurredAtMs, attributes: { senderId: peerId },
    content: { data: { connectionId, messageId: eventId, senderId: peerId, replyTarget }, parts }, ...(files.length && { files }) };
}

type Receiver = { submit(batch: VarinEventBatch): Promise<VarinEventReceipt> };

export async function receiveWeChat(initial: string | null, connectionId: string, client: Pick<WeChatClient, 'updates' | 'bot' | 'download'>,
  receiver: Receiver, signal: AbortSignal) {
  let cursor = initial, wait = 35_000, ready = false;
  while (!signal.aborted) {
    const batch = await client.updates(cursor ?? '', wait, signal);
    if (!batch) continue;
    if (typeof batch.longpolling_timeout_ms === 'number' && batch.longpolling_timeout_ms > 0) wait = batch.longpolling_timeout_ms;
    const messages = Array.isArray(batch.msgs) ? batch.msgs.map(record) : [];
    for (const raw of messages) {
      const event = await incoming(raw, connectionId, client, signal);
      if (event) cursor = (await receiver.submit({ expectedCursor: cursor, nextCursor: cursor, events: [event] })).cursor;
    }
    const next = typeof batch.get_updates_buf === 'string' && batch.get_updates_buf ? batch.get_updates_buf : cursor;
    if (!ready || next !== cursor) {
      cursor = (await receiver.submit({ expectedCursor: cursor, nextCursor: next, events: [] })).cursor;
      ready = true;
    }
  }
}
