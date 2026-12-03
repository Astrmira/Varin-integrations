const assert = require('node:assert/strict');
const { createCipheriv, createDecipheriv } = require('node:crypto');
const { appendFile } = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');

const telegramBytes = Buffer.from('source,amount\ntelegram,19\n');
const wechatBytes = Buffer.from('source,amount\nwechat,23\n');
const key = Buffer.from('0123456789abcdef');
let wechatEvent, uploadKey, wechatReplayAcknowledged = false;
const report = (provider, entry) => appendFile(process.env.INTEGRATIONS_TEST_MESSAGING_LOG, JSON.stringify({ provider, ...entry }) + '\n');
const encrypt = (bytes, key) => {
  const cipher = createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(bytes), cipher.final()]);
};

async function telegram(url, init) {
  const respond = result => Response.json({ ok: true, result });
  if (url.pathname === '/file/bot74001:fixture-token/documents/source.csv')
    return new Response(telegramBytes, { headers: { 'Content-Type': 'text/csv' } });
  assert.ok(url.pathname.startsWith('/bot74001:fixture-token/'), 'Telegram fixture received an unexpected bot credential');
  const method = url.pathname.split('/').at(-1);
  if (method === 'sendDocument') {
    const form = init.body;
    const file = form.get('document');
    await report('telegram', { method, target: form.get('chat_id'), topic: Number(form.get('message_thread_id')),
      replyTo: JSON.parse(form.get('reply_parameters')).message_id, filename: file.name, contents: Buffer.from(await file.arrayBuffer()).toString('utf8') });
    return respond({ message_id: 902 });
  }
  const body = JSON.parse(init.body);
  switch (method) {
    case 'getMe': return respond({ id: 74001, is_bot: true, username: 'varin_fixture_bot' });
    case 'getWebhookInfo': return respond({ url: '' });
    case 'getChat': return respond({ id: -99001, type: 'supergroup', title: 'Fixture forum' });
    case 'getFile':
      assert.equal(body.file_id, 'telegram-original');
      return respond({ file_path: 'documents/source.csv', file_size: telegramBytes.length });
    case 'getUpdates':
      if (!body.offset) {
        if (telegramAcknowledged) {
          await delay(30_000, undefined, { signal: init.signal });
          return respond([]);
        }
        await delay(1100, undefined, { signal: init.signal });
        telegramEvent ??= { update_id: 771, message: { message_id: 115, message_thread_id: 15, is_topic_message: true,
          date: Math.floor(Date.now() / 1000), chat: { id: -99001, type: 'supergroup' }, from: { id: 81001, is_bot: false },
          caption: 'Fixture Telegram original', document: { file_id: 'telegram-original', file_unique_id: 'telegram-unique',
            file_name: 'fixture-telegram.csv', mime_type: 'text/csv', file_size: telegramBytes.length } } };
        return respond([telegramEvent]);
      }
      assert.equal(body.offset, 772);
      if (!telegramAcknowledged) await report('telegram', { method: 'acknowledge', offset: body.offset });
      telegramAcknowledged = true;
      return respond([]);
    case 'sendMessage':
      await report('telegram', { method, target: body.chat_id, topic: body.message_thread_id, replyTo: body.reply_parameters?.message_id, text: body.text });
      return respond({ message_id: 901 });
    default: throw new Error('Unexpected Telegram fixture method.');
  }
}
let telegramAcknowledged = false, telegramEvent;

async function wechat(url, init) {
  const method = url.pathname.split('/').at(-1);
  if (method === 'get_bot_qrcode') return Response.json({ qrcode: 'fixture-qr', qrcode_img_content: 'https://weixin.qq.com/fixture/pair' });
  if (method === 'get_qrcode_status') {
    assert.equal(url.searchParams.get('qrcode'), 'fixture-qr');
    if (!url.searchParams.has('verify_code')) return Response.json({ status: 'need_verifycode' });
    assert.equal(url.searchParams.get('verify_code'), '135790');
    return Response.json({ status: 'confirmed', bot_token: 'wechat-fixture-token', ilink_bot_id: 'fixture@im.bot',
      ilink_user_id: 'fixture@im.wechat', baseurl: 'https://ilinkai.weixin.qq.com' });
  }
  assert.equal(init.headers?.Authorization, 'Bearer wechat-fixture-token');
  const body = JSON.parse(init.body);
  switch (method) {
    case 'getupdates':
      if (!body.get_updates_buf) {
        wechatEvent ??= { message_id: 'wechat-message-123', from_user_id: 'fixture@im.wechat', message_state: 2, message_type: 1,
          create_time_ms: Date.now(), context_token: 'wechat-secret-context', item_list: [
            { type: 1, text_item: { text: 'Fixture WeChat original' } },
            { type: 4, msg_id: 'wechat-file', file_item: { file_name: 'fixture-wechat.csv', len: String(wechatBytes.length),
              media: { encrypt_query_param: 'wechat-fixture-download', aes_key: key.toString('base64'), encrypt_type: 1 } } },
          ] };
        return Response.json({ ret: 0, get_updates_buf: 'wechat-committed', msgs: [
          { ...wechatEvent, message_id: 'stranger-message', from_user_id: 'stranger@im.wechat', context_token: 'stranger-secret' },
          wechatEvent,
        ] });
      }
      if (body.get_updates_buf === 'wechat-committed') return Response.json({ ret: 0, get_updates_buf: 'wechat-replayed', msgs: [wechatEvent] });
      assert.equal(body.get_updates_buf, 'wechat-replayed');
      if (!wechatReplayAcknowledged) await report('wechat', { method: 'acknowledge-replay' });
      wechatReplayAcknowledged = true;
      await delay(30_000, undefined, { signal: init.signal });
      return Response.json({ ret: 0, get_updates_buf: 'wechat-replayed', msgs: [] });
    case 'getuploadurl':
      assert.equal(body.to_user_id, 'fixture@im.wechat');
      assert.equal(body.media_type, 3);
      uploadKey = Buffer.from(body.aeskey, 'hex');
      return Response.json({ upload_param: 'wechat-fixture-upload' });
    case 'sendmessage':
      assert.equal(body.msg.to_user_id, 'fixture@im.wechat');
      assert.equal(body.msg.context_token, 'wechat-secret-context');
      await report('wechat', { method, target: body.msg.to_user_id, clientId: body.msg.client_id,
        items: body.msg.item_list.map(item => item.text_item ? { text: item.text_item.text } : {
          filename: item.file_item.file_name, parameter: item.file_item.media.encrypt_query_param,
        }) });
      return Response.json({ ret: 0, message_id: 'wechat-outbound' });
    default: throw new Error('Unexpected WeChat fixture method.');
  }
}

module.exports = async function messagingProvider(url, init) {
  if (url.origin === 'https://api.telegram.org') return telegram(url, init);
  if (url.origin === 'https://ilinkai.weixin.qq.com') return wechat(url, init);
  if (url.origin === 'https://novac2c.cdn.weixin.qq.com') {
    if (url.searchParams.get('encrypted_query_param') === 'wechat-fixture-download') return new Response(encrypt(wechatBytes, key));
    assert.equal(url.searchParams.get('encrypted_query_param'), 'wechat-fixture-upload');
    const cipher = createDecipheriv('aes-128-ecb', uploadKey, null);
    const bytes = Buffer.concat([cipher.update(init.body), cipher.final()]);
    await report('wechat', { method: 'upload', contents: bytes.toString('utf8') });
    return new Response(null, { headers: { 'x-encrypted-param': 'wechat-upload-receipt' } });
  }
  return null;
};
