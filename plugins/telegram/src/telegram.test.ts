import assert from 'node:assert/strict';
import test from 'node:test';
import type { VarinEventBatch } from '@varin/extension-contract';
import { messageParts, sendParts } from '../../../shared/message-delivery.js';
import { receiveTelegram } from './inbound.js';
import { destination, TelegramClient } from './provider.js';

test('Telegram confirms the offset only after the original event commits and resumes from the Native cursor', async () => {
  const controller = new AbortController();
  const calls: Array<number | undefined> = [], writes: VarinEventBatch[] = [];
  const update = { update_id: 31, message: { message_id: 1, from: { id: 7 }, chat: { id: -8, type: 'supergroup' },
    message_thread_id: 17, date: 1700000000, document: { file_id: 'accepted', file_unique_id: 'file-id', file_name: 'original.csv' } } };
  const client = {
    updates: async (offset: number | undefined) => {
      calls.push(offset);
      if (offset === undefined) return [update];
      controller.abort();
      return [];
    },
    download: async () => ({ bytes: Buffer.from('one,two\n', 'utf8'), filename: 'provider-name.csv', mime: 'text/csv' }),
  };
  const owner = { submit: async (batch: VarinEventBatch) => {
    if (batch.events.length && !writes.some(batch => batch.events.length)) {
      writes.push(batch);
      throw new Error('Native was stopped before accepting the event');
    }
    writes.push(batch);
    return { cursor: batch.nextCursor, accepted: batch.events.length, duplicates: 0 };
  } };
  await assert.rejects(receiveTelegram(null, 'bot:test', client, owner, controller.signal), /before accepting/);
  assert.deepEqual(calls, [undefined]);
  await receiveTelegram(writes[0]!.nextCursor, 'bot:test', client, owner, controller.signal);
  assert.deepEqual(calls, [undefined, undefined, 32]);
  const [event] = writes.filter(batch => batch.events.length).at(-1)!.events;
  assert.equal(event?.objectId, '-8:17');
  assert.deepEqual(event?.content.data, { chatId: '-8', senderId: '7', chatType: 'supergroup', topicId: 17, connectionId: 'bot:test',
    replyTarget: { chatId: '-8', topicId: 17, messageId: 1 } });
  assert.deepEqual(event?.files, [{ fileId: 'file-id', filename: 'original.csv', mimeType: 'text/csv', bytesBase64: 'b25lLHR3bwo=' }]);
});

test('Telegram keeps a confirmed prefix when the next reply may have been sent', async () => {
  const calls: unknown[] = [];
  const signal = new AbortController().signal;
  const client = new TelegramClient('31:fixture', async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    if (calls.length === 2) throw new TypeError('Connection lost after writing request');
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
  const chat = destination({ chatId: '-12', topicId: 13, messageId: 15 });
  const result = await sendParts(messageParts([{ kind: 'text', text: 'first🧪later' }], 5, signal), async part => client.prepare(chat, part),
    part => client.send(part, signal), signal);
  assert.deepEqual(calls, [{ chat_id: '-12', message_thread_id: 13, reply_parameters: { message_id: 15 }, text: 'first' },
    { chat_id: '-12', message_thread_id: 13, reply_parameters: { message_id: 15 }, text: '🧪lat' }]);
  assert.deepEqual(result, { status: 'partial', data: { delivery: 'outcome_unknown', messageIds: ['1'], confirmedParts: 1 } });
});
