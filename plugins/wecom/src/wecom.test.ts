import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import test from 'node:test';
import { decryptWeCom, wecomEvent } from './client.js';

test('WeCom uses the direct sender as the reply target and represents an unknown provider timestamp explicitly', async () => {
  const input = { aibotid: 'bot', msgid: 'event', chattype: 'single', msgtype: 'voice', from: { userid: 'sender' },
    voice: { content: 'Continue with this' }, response_url: 'private-response-url' };
  const event = await wecomEvent(input, 'bot', 'bot:bot', new AbortController().signal);
  assert.equal(event?.occurredAtMs, 0);
  assert.equal(event?.objectId, 'single:sender');
  assert.deepEqual(event?.content.data, { chatId: 'sender', chatType: 'single', senderId: 'sender', connectionId: 'bot:bot', messageId: 'event',
    providerTimeUnknown: true, replyTarget: { chatId: 'sender' } });
  assert.deepEqual(await wecomEvent(input, 'different-bot', 'bot:other', new AbortController().signal), undefined);
});

test('WeCom rejects corrupt provider encrypted media instead of exposing padding bytes', () => {
  const key = Buffer.alloc(32, 42), cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const invalid = Buffer.alloc(32, 9);
  invalid[23] = 8;
  const encrypted = Buffer.concat([cipher.update(invalid), cipher.final()]);
  assert.throws(() => decryptWeCom(encrypted, key.toString('base64')), /unreadable encrypted attachment/);
});
