import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVarinEventBatch } from '@varin/extension-contract';
import { deliver } from './delivery.js';
import { incomingMessage } from './inbound.js';
import { FeishuClient, FeishuError, messageNonce } from './provider.js';

const signal = () => new AbortController().signal;
const media = Buffer.from('original bytes');
const inbound = { sender: { sender_type: 'user', sender_id: { open_id: 'ou_user' } }, message: { message_id: 'om_a',
  chat_id: 'oc_chat', thread_id: 'omt_topic', chat_type: 'group', create_time: '1700000000000', message_type: 'file',
  content: JSON.stringify({ file_key: 'file_original', file_name: 'original.json' }) } };

test('a reply in a topic retains its sender, destination and arbitrary original file', async () => {
  const envelope = await incomingMessage(inbound, 'feishu:app', { resource: async (...args) => {
    assert.deepEqual(args.slice(0, 3), ['om_a', 'file_original', 'file']);
    return { bytes: media, mime: 'application/json' };
  } }, signal());
  assert.ok(envelope);
  assert.equal(envelope.objectId, 'omt_topic');
  assert.equal(envelope.senderId, 'ou_user');
  assert.equal(envelope.occurredAtMs, 1700000000000);
  assert.deepEqual(envelope.content.data, { connectionId: 'feishu:app', messageId: 'om_a', chatId: 'oc_chat', senderId: 'ou_user',
    topicId: 'omt_topic', replyTarget: { replyTo: 'om_a', inThread: true } });
  assert.deepEqual(envelope.files?.map(file => Buffer.from(file.bytesBase64, 'base64')), [media]);
  assert.equal(parseVarinEventBatch({ expectedCursor: null, nextCursor: 'om_a', events: [envelope] }).events[0]?.eventId, 'om_a');
  const own = { ...inbound, sender: { ...inbound.sender, sender_type: 'app' } };
  assert.equal(await incomingMessage(own, 'feishu:app', { resource: async () => assert.fail('Bot messages must not reenter') }, signal()), undefined);
  await assert.rejects(incomingMessage(inbound, 'feishu:app', { resource: async () => { throw new FeishuError(503); } }, signal()), /HTTP 503/);
});

test('task delivery uses the original thread, reassembles selected files and distinguishes an unknown send', async () => {
  const sent: Array<Record<string, unknown>> = [];
  let upload: Buffer | undefined;
  const client = new FeishuClient({ appId: 'id', appSecret: 'secret', platform: 'feishu' }, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://open.feishu.cn');
    if (url.pathname.includes('tenant_access_token')) return Response.json({ code: 0, tenant_access_token: 'token', expire: 7_200 });
    if (url.pathname.endsWith('/files')) {
      const file = (init?.body as FormData).get('file') as File;
      assert.equal(file.name, 'file.txt');
      upload = Buffer.from(await file.arrayBuffer());
      return Response.json({ code: 0, data: { file_key: 'uploaded' } });
    }
    assert.equal(url.pathname, '/open-apis/im/v1/messages/om_a/reply');
    const message = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(message);
    if (sent.length === 1) return Response.json({ code: 0, data: { message_id: 'om_confirmed' } });
    throw new TypeError('Provider closed the connection after sending');
  });
  const result = await deliver(client, { replyTo: 'om_a', inThread: true }, [{ kind: 'text', text: 'The approved result' },
    { kind: 'attachment', attachment: { ref: 'attachment:approved', filename: 'file.txt', mimeType: 'text/plain', byteLength: 6 } }],
    'operation', signal(), {
      readAttachment: async (ref, offset) => {
        assert.equal(ref, 'attachment:approved');
        return { bytesBase64: Buffer.from(offset ? 'bar' : 'foo').toString('base64'), nextOffset: offset ? 6 : 3, eof: offset === 3 };
      },
      readMedia: async () => assert.fail('Only the selected attachment is needed'),
    });
  assert.deepEqual(upload, Buffer.from('foobar'));
  assert.deepEqual(sent.map(message => [message.uuid, message.reply_in_thread, message.msg_type]), [
    [messageNonce('operation', 0), true, 'text'], [messageNonce('operation', 1), true, 'file'],
  ]);
  assert.deepEqual(result, { status: 'partial', data: { messageIds: ['om_confirmed'], delivery: 'outcome_unknown', confirmedParts: 1 } });
});
