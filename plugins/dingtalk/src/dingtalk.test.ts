import assert from 'node:assert/strict';
import test from 'node:test';
import { sendParts, messageParts } from '../../../shared/message-delivery.js';
import { DingClient, dingEvent } from './client.js';

const signal = new AbortController().signal;

test('DingTalk preserves an external direct sender without leaking the callback or inventing a staff ID', async () => {
  const event = await dingEvent({ robotCode: 'app', msgId: 'msg', conversationType: '1', conversationId: 'chat', senderId: 'external',
    sessionWebhook: 'secret-webhook', createAt: 1796291000000, msgtype: 'text', text: { content: ' Task request ' } },
  'app', 'bot:app', async () => { throw new Error('An attachment was not expected'); }, signal);
  assert.equal(event?.senderId, 'external');
  assert.equal(event?.objectId, 'direct:chat');
  assert.deepEqual(event?.content.data, { chatId: 'chat', chatType: 'direct', senderId: 'external', connectionId: 'bot:app', messageId: 'msg', replyTarget: null });
  assert.deepEqual(event?.content.parts, [{ kind: 'text', text: 'Task request' }]);
});

test('DingTalk does not report acceptance when a successful batch receipt rejects the selected recipient', async () => {
  let sends = 0;
  const bot = new DingClient({ appId: 'app', secret: 'secret' }, async (url, input) => {
    if (String(url).endsWith('/oauth2/accessToken')) return Response.json({ accessToken: 'test', expireIn: 7200 });
    sends++;
    assert.match(String(url), /\/oToMessages\/batchSend$/);
    assert.deepEqual(JSON.parse(String(input?.body)).userIds, ['employee']);
    return Response.json({ processQueryKey: 'accepted-request', invalidStaffIdList: ['employee'] });
  });
  const outbound = await bot.outbound({ chatType: 'direct', chatId: 'employee' });
  const result = await sendParts(messageParts([{ kind: 'text', text: 'Result' }], 3500, signal),
    item => outbound.prepare(item, signal), (value, index) => outbound.send(value, 'original-op', index, signal), signal);
  assert.equal(sends, 1);
  assert.equal(result.status, 'rejected');
  assert.match(JSON.stringify(result.data), /recipient_unavailable/);
});
