import assert from 'node:assert/strict';
import test from 'node:test';
import type { VarinEventBatch } from '@varin/extension-contract';
import { sendParts, messageParts } from '../../../shared/message-delivery.js';
import { beginQR, pollQR, WeChatClient } from './ilink.js';
import { incoming, receiveWeChat } from './inbound.js';
import { openReply, sealReply } from './reply.js';

const bot = { token: 'fixture-secret', botId: 'fixture@im.bot', peerId: 'owner@im.wechat', baseUrl: 'https://ilinkai.weixin.qq.com' };
const signal = new AbortController().signal;

test('WeChat pairing follows a provider redirect and sends a PIN only when entered', async () => {
  const requests: URL[] = [];
  const fetch: typeof globalThis.fetch = async input => {
    const url = new URL(String(input));
    requests.push(url);
    return Response.json([
      { qrcode: 'challenge', qrcode_img_content: 'https://weixin.qq.com/challenge' },
      { status: 'scaned_but_redirect', redirect_host: 'region.weixin.qq.com' },
      { status: 'confirmed_but_need_verifycode' },
      { status: 'confirmed', bot_token: bot.token, ilink_bot_id: bot.botId, ilink_user_id: bot.peerId },
    ][requests.length - 1]);
  };
  const qr = await beginQR(signal, fetch);
  const redirect = await pollQR(qr, undefined, signal, fetch);
  assert.equal(redirect.status, 'redirect');
  if (redirect.status !== 'redirect') return;
  const migrated = { ...qr, baseUrl: redirect.baseUrl };
  assert.deepEqual(await pollQR(migrated, undefined, signal, fetch), { status: 'pin' });
  assert.deepEqual(await pollQR(migrated, '12345', signal, fetch), { status: 'confirmed', bot: { ...bot, baseUrl: 'https://region.weixin.qq.com' } });
  assert.equal(requests[1]!.searchParams.has('verify_code'), false);
  assert.equal(requests[2]!.host, 'region.weixin.qq.com');
  assert.equal(requests[3]!.searchParams.get('verify_code'), '12345');
});

test('WeChat routes only the paired private sender and seals a replay-stable reply target', async () => {
  const events: VarinEventBatch[] = [];
  const controller = new AbortController();
  const original = { message_type: 1, from_user_id: bot.peerId, create_time_ms: Date.now(), message_id: 'm-1',
    context_token: 'provider-context', item_list: [{ type: 1, text_item: { text: 'Keep going' } }] };
  const client = { bot, updates: async (previous: string) => {
    if (!previous) return { get_updates_buf: 'after', msgs: [
      { ...original, from_user_id: 'other@im.wechat' }, { ...original, group_id: 'group' }, original,
    ] };
    assert.equal(previous, 'after');
    controller.abort();
    return null;
  }, download: async () => { throw new Error('No downloads in this fixture'); } };
  await receiveWeChat(null, 'bot:test', client, { submit: async batch => {
    events.push(batch);
    return { cursor: batch.nextCursor, accepted: batch.events.length, duplicates: 0 };
  } }, controller.signal);
  const queued = events.flatMap(batch => batch.events);
  assert.equal(queued.length, 1);
  assert.doesNotMatch(JSON.stringify(events), /provider-context|other@im.wechat/);
  assert.equal(events[0]!.nextCursor, null);
  assert.equal(events.at(-1)!.nextCursor, 'after');
  const sealed = sealReply(original.context_token, original.message_id, bot);
  assert.deepEqual(queued[0]!.content.data, { connectionId: 'bot:test', messageId: 'm-1', senderId: bot.peerId,
    replyTarget: { peerId: bot.peerId, replyTicket: sealed } });
  assert.deepEqual(await incoming(original, 'bot:test', client, signal), queued[0]);
  assert.equal(openReply(sealed, bot), original.context_token);
  assert.equal(openReply(sealed, { ...bot, token: 'another-session' }), undefined);
});

test('WeChat treats an HTTP success with a business error as rejected without retrying the send', async () => {
  let sends = 0;
  const client = new WeChatClient(bot, async () => {
    sends++;
    return Response.json({ ret: -14, errmsg: 'fixture' });
  });
  const result = await sendParts(messageParts([{ kind: 'text', text: 'Result kept in Varin' }], 4000, signal),
    part => client.prepare(part, signal), part => client.send(part, 'fixture-context', 'fixture-operation', signal), signal);
  assert.equal(sends, 1);
  assert.equal(result.status, 'rejected');
  assert.match(JSON.stringify(result.data), /ended the bot session/);
});
