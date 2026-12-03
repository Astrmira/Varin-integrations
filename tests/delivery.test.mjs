import assert from 'node:assert/strict';
import test from 'node:test';
import { DingClient } from '../plugins/dingtalk/src/client.ts';
import { QQClient } from '../plugins/qqbot/src/client.ts';
import { deliver } from '../plugins/feishu/src/delivery.ts';
import { FeishuClient } from '../plugins/feishu/src/provider.ts';
import { messageParts, sendParts } from '../shared/message-delivery.ts';

test('a token failure before sending a text reply leaves no message with an unknown outcome', async () => {
  for (const Client of [DingClient, QQClient]) {
    const requests = [];
    const client = new Client({ appId: 'fixture', secret: 'fixture' }, async address => {
      requests.push(new URL(address).pathname);
      throw new TypeError('Token service unavailable');
    });
    const signal = new AbortController().signal;
    const target = await client.outbound({ chatId: 'fixture', chatType: 'direct' });
    const result = await sendParts(messageParts([{ kind: 'text', text: 'Hello' }], 2000, signal),
      part => target.prepare(part, signal), (part, index) => target.send(part, 'fixture', index, signal), signal);
    assert.equal(requests.length, 1);
    assert.match(requests[0], /accessToken/i);
    assert.equal(result.status, 'rejected');
    assert.deepEqual(result.data.messageIds, []);
  }
});

test('long replies split at paragraph boundaries and preserve Markdown fences', async () => {
  const signal = new AbortController().signal;
  const responses = [];
  const text = 'One paragraph.\n\n```js\nconst first = 1;\nconst second = 2;\n```\n\nLast paragraph.';
  for await (const part of messageParts([{ kind: 'text', text }], 32, signal)) responses.push(part.text);
  assert.ok(responses.every(part => part.length <= 32 && (part.match(/```/g)?.length ?? 0) % 2 === 0));
  assert.ok(responses.some(part => part.includes('```js\nconst first = 1;\n```')));
  assert.ok(responses.some(part => part.includes('```js\nconst second = 2;\n```')));
});

test('Feishu retains confirmed messages if its token refresh fails between sends', async () => {
  const calls = [];
  const client = new FeishuClient({ appId: 'fixture', appSecret: 'fixture', platform: 'feishu' }, async url => {
    const endpoint = new URL(url).pathname;
    if (endpoint.includes('tenant_access_token')) {
      calls.push('token');
      if (calls.length > 1) throw new TypeError('Token service unavailable');
      return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 0 });
    }
    calls.push('message');
    return Response.json({ code: 0, data: { message_id: 'first' } });
  });
  const response = await deliver(client, { chatId: 'fixture' }, [{ kind: 'text', text: 'First' }, { kind: 'text', text: 'Second' }],
    'operation', new AbortController().signal);
  assert.deepEqual(calls, ['token', 'message', 'token']);
  assert.equal(response.status, 'partial');
  assert.equal(response.data.delivery, 'rejected');
  assert.deepEqual(response.data.messageIds, ['first']);
});
