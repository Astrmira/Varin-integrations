import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { QQClient, qqEvent } from './client.js';

const signal = new AbortController().signal;
const hash = (bytes: Buffer, algorithm = 'md5') => createHash(algorithm).update(bytes).digest('hex');
const response = (body: unknown) => Response.json(body);
const app = { appId: 'fixture', secret: 'fixture' };

test('QQ chunked upload confirms the exact original bytes before sending a reply', async () => {
  const size = 8 * 1024 * 1024, bytes = Buffer.alloc(21 * 1024 * 1024);
  for (let index = 0; index < 3; index++) bytes.subarray(index * size, (index + 1) * size).fill(index + 1);
  const uploaded: string[] = [], confirmed: string[] = [];
  const bot = new QQClient(app, async (input, request) => {
    const url = new URL(String(input));
    if (url.hostname === 'bots.qq.com') return response({ access_token: 'test', expires_in: 3600 });
    if (url.hostname === 'upload.myqcloud.com') {
      assert.equal(request?.method, 'PUT');
      uploaded.push(hash(Buffer.from(request.body as Uint8Array)));
      return new Response(null);
    }
    const body = JSON.parse(String(request?.body));
    const method = url.pathname.split('/').at(-1);
    assert.match(url.pathname, /^\/v2\/users\/c2c\//);
    if (method === 'upload_prepare') {
      assert.deepEqual(body, { file_type: 4, file_name: 'original.bin', file_size: bytes.length, md5: hash(bytes),
        sha1: hash(bytes, 'sha1'), md5_10m: hash(bytes.subarray(0, 10 * 1024 * 1024)) });
      return response({ upload_id: 'session', block_size: size, parts: [3, 1, 2].map(index => ({
        index, presigned_url: `https://upload.myqcloud.com/${index}`,
      })) });
    }
    if (method === 'upload_part_finish') {
      assert.equal(body.part_index, confirmed.length + 1);
      assert.equal(body.block_size, bytes.subarray(confirmed.length * size, body.part_index * size).length);
      confirmed.push(body.md5);
      return response({});
    }
    if (method === 'files') {
      assert.deepEqual(body, { upload_id: 'session' });
      return response({ file_info: 'approved-upload' });
    }
    assert.equal(method, 'messages');
    assert.equal(body.msg_id, 'original-message');
    assert.deepEqual(body.media, { file_info: 'approved-upload' });
    return response({ id: 'delivery' });
  });
  const outbound = await bot.outbound({ chatId: 'c2c', chatType: 'direct', messageId: 'original-message' });
  const prepared = await outbound.prepare({ bytes, filename: 'original.bin', mimeType: 'application/octet-stream' }, signal);
  const expected = [0, 1, 2].map(index => hash(bytes.subarray(index * size, (index + 1) * size)));
  assert.deepEqual(uploaded, expected);
  assert.deepEqual(confirmed, expected);
  assert.equal(await outbound.send(prepared, 'op', 0, signal), 'delivery');
});

test('QQ public channel images use the channel multipart API and preserve the original reply anchor', async () => {
  const target = { chatId: 'channel-9', chatType: 'channel', messageId: 'msg' };
  const incoming = await qqEvent('AT_MESSAGE_CREATE', { id: 'msg', author: { id: 'sender' }, channel_id: target.chatId, guild_id: 'guild', content: 'Example' },
    'bot:fixture:guild', fetch, signal);
  assert.deepEqual((incoming?.content.data as { replyTarget?: unknown })?.replyTarget, target);
  const bytes = Buffer.from('png-test-bytes');
  const bot = new QQClient({ ...app, channelMode: 'guild' }, async (input, request) => {
    const url = new URL(String(input));
    if (url.hostname === 'bots.qq.com') return response({ access_token: 'test', expires_in: 3600 });
    assert.equal(url.pathname, '/channels/channel-9/messages');
    assert.ok(request?.body instanceof FormData);
    assert.equal(request.body.get('msg_id'), 'msg');
    const image = request.body.get('file_image');
    assert.ok(image instanceof File);
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
    return response({ id: 'channel-delivery' });
  });
  const outbound = await bot.outbound(target);
  const prepared = await outbound.prepare({ bytes, filename: 'original.png', mimeType: 'image/png' }, signal);
  assert.equal(await outbound.send(prepared, 'op', 1, signal), 'channel-delivery');
});
