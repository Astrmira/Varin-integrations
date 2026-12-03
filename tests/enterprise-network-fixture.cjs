const assert = require('node:assert/strict');
const { appendFile } = require('node:fs/promises');
const { createCipheriv } = require('node:crypto');
const original = slug => Buffer.from(`source,total\n${slug},17\n`);
const report = (slug, event) => appendFile(process.env.INTEGRATIONS_TEST_MESSAGING_LOG, JSON.stringify({ provider: slug, ...event }) + '\n');

function mockGateway() {
  const actual = globalThis.WebSocket, base = process.env.INTEGRATIONS_TEST_GATEWAY;
  const hosts = { 'openws.work.weixin.qq.com': 'wecom', 'fixture-stream.dingtalk.com': 'dingtalk', 'fixture-qq.sgroup.qq.com': 'qqbot' };
  if (!base || !actual) return;
  globalThis.WebSocket = class extends actual {
    constructor(input, protocols) {
      const url = new URL(input);
      const slug = hosts[url.hostname];
      super(slug ? `${base}/${slug}${url.search}` : input, protocols);
    }
  };
}
mockGateway();

module.exports = async function enterpriseProvider(url, init) {
  if (url.origin === 'https://download.work.weixin.qq.com' && url.pathname === '/wecom-original') {
    const key = Buffer.alloc(32, 23), file = original('wecom'), padding = 32 - file.length % 32;
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    return new Response(Buffer.concat([cipher.update(Buffer.concat([file, Buffer.alloc(padding, padding)])), cipher.final()]),
      { headers: { 'Content-Disposition': 'attachment; filename="fixture-wecom.csv"', 'Content-Type': 'text/csv' } });
  }
  if (url.origin === 'https://api.dingtalk.com') {
    const body = JSON.parse(init.body);
    if (url.pathname === '/v1.0/gateway/connections/open') {
      assert.equal(body.clientId, 'fixture-dingtalk');
      assert.equal(body.clientSecret, 'fixture-enterprise-secret');
      assert.deepEqual(body.subscriptions, [{ type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' }]);
      return Response.json({ endpoint: 'wss://fixture-stream.dingtalk.com', ticket: 'dingtalk-ticket' });
    }
    if (url.pathname === '/v1.0/oauth2/accessToken') {
      assert.deepEqual(body, { appKey: 'fixture-dingtalk', appSecret: 'fixture-enterprise-secret' });
      return Response.json({ accessToken: 'fixture-dingtalk-token', expireIn: 7200 });
    }
    assert.equal(init.headers['x-acs-dingtalk-access-token'], 'fixture-dingtalk-token');
    if (url.pathname === '/v1.0/robot/messageFiles/download') {
      assert.deepEqual(body, { downloadCode: 'ding-original', robotCode: 'fixture-dingtalk' });
      return Response.json({ downloadUrl: 'https://fixture-assets.dingtalk.com/ding-original' });
    }
    if (url.pathname === '/v1.0/robot/groupMessages/send') {
      await report('dingtalk', { method: 'send', chatId: body.openConversationId, type: body.msgKey, message: JSON.parse(body.msgParam) });
      return Response.json({ processQueryKey: 'ding-delivery' });
    }
    throw new Error('Unrecognized DingTalk fixture request.');
  }
  if (url.origin === 'https://fixture-assets.dingtalk.com') return new Response(original('dingtalk'), { headers: { 'Content-Type': 'text/csv' } });
  if (url.origin === 'https://oapi.dingtalk.com') {
    if (url.pathname === '/gettoken') return Response.json({ errcode: 0, access_token: 'ding-media-token', expires_in: 7200 });
    assert.equal(url.pathname, '/media/upload');
    assert.equal(url.searchParams.get('access_token'), 'ding-media-token');
    const file = init.body.get('media');
    await report('dingtalk', { method: 'upload', filename: file.name, contents: Buffer.from(await file.arrayBuffer()).toString('utf8') });
    return Response.json({ errcode: 0, media_id: '@ding-media' });
  }
  if (url.origin === 'https://bots.qq.com' && url.pathname === '/app/getAppAccessToken') {
    assert.deepEqual(JSON.parse(init.body), { appId: 'fixture-qqbot', clientSecret: 'fixture-enterprise-secret' });
    return Response.json({ access_token: 'fixture-qqbot-token', expires_in: 7200 });
  }
  if (url.origin === 'https://multimedia.nt.qq.com.cn') return new Response(original('qqbot'), { headers: { 'Content-Type': 'text/csv' } });
  if (url.origin === 'https://api.sgroup.qq.com') {
    assert.equal(init.headers.Authorization, 'QQBot fixture-qqbot-token');
    if (url.pathname === '/gateway') return Response.json({ url: 'wss://fixture-qq.sgroup.qq.com' });
    const body = JSON.parse(init.body);
    if (url.pathname === '/v2/groups/qq-group/files') {
      assert.equal(body.file_type, 4);
      assert.equal(body.srv_send_msg, false);
      await report('qqbot', { method: 'upload', filename: body.file_name, contents: Buffer.from(body.file_data, 'base64').toString('utf8') });
      return Response.json({ file_info: 'qq-file' });
    }
    if (url.pathname === '/v2/groups/qq-group/messages') {
      assert.equal(body.msg_id, 'qq-123');
      await report('qqbot', { method: 'send', message: body.content, mediaId: body.media?.file_info, seq: body.msg_seq });
      return Response.json({ id: `qq-result-${body.msg_seq}` });
    }
    throw new Error('Unrecognized QQ fixture request.');
  }
  return null;
};
