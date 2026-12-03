import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { appendFile } from 'node:fs/promises';

export const enterpriseBytes = slug => Buffer.from(`source,total\n${slug},17\n`);
const wecomKey = Buffer.alloc(32, 23);

export async function startEnterpriseGateway(WebSocketServer, log) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const armed = new Set(), clients = new Set();
  let qqSocket;
  const report = (slug, entry) => appendFile(log, JSON.stringify({ provider: slug, ...entry }) + '\n');
  server.on('connection', (socket, request) => {
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    const url = new URL(request.url, 'http://localhost');
    const slug = url.pathname.slice(1);
    const send = frame => { if (socket.readyState === 1) socket.send(JSON.stringify(frame)); };
    const handle = handler => socket.on('message', bytes => {
      void Promise.resolve().then(() => handler(JSON.parse(bytes.toString()))).catch(error => {
        console.error(error);
        socket.close(1011, 'fixture rejected frame');
      });
    });
    if (slug === 'wecom') {
      const original = enterpriseBytes(slug);
      const uploads = new Map();
      handle(async frame => {
        const { cmd, body, headers } = frame;
        const reply = data => send({ headers, errcode: 0, body: data });
        switch (cmd) {
          case 'aibot_subscribe': {
            assert.deepEqual(body, { bot_id: 'fixture-wecom', secret: 'fixture-enterprise-secret' });
            reply({});
            if (!armed.has(slug)) break;
            const original = { msgid: 'wecom-123', aibotid: 'fixture-wecom', chatid: 'wecom-group', chattype: 'group',
              from: { userid: 'wecom-owner' }, create_time: Math.floor(Date.now() / 1000), msgtype: 'file',
              file: { url: 'https://download.work.weixin.qq.com/wecom-original', aeskey: wecomKey.toString('base64') } };
            for (const req_id of ['push-first', 'push-duplicate']) send({ cmd: 'aibot_msg_callback', headers: { req_id }, body: original });
            break;
          }
          case 'ping': reply({}); break;
          case 'aibot_upload_media_init':
            assert.equal(body.filename, 'fixture-wecom.csv');
            assert.equal(body.total_size, original.length);
            assert.equal(body.md5, createHash('md5').update(original).digest('hex'));
            uploads.set('wecom-upload', []);
            reply({ upload_id: 'wecom-upload' });
            break;
          case 'aibot_upload_media_chunk':
            uploads.get(body.upload_id).push(Buffer.from(body.base64_data, 'base64'));
            reply({});
            break;
          case 'aibot_upload_media_finish':
            await report(slug, { method: 'upload', contents: Buffer.concat(uploads.get(body.upload_id)).toString('utf8') });
            reply({ media_id: 'wecom-file' });
            break;
          case 'aibot_send_msg':
            await report(slug, { method: 'send', chatId: body.chatid, text: body.markdown?.content, mediaId: body.file?.media_id });
            reply({ msgid: `served-${headers.req_id}` });
            break;
          default: throw new Error('Unexpected WeCom command.');
        }
      });
    } else if (slug === 'dingtalk') {
      assert.equal(url.searchParams.get('ticket'), 'dingtalk-ticket');
      const topic = '/v1.0/im/bot/messages/get';
      handle(async frame => {
        assert.equal(frame.code, 200);
        await report(slug, { method: 'ack', delivery: frame.headers.messageId });
      });
      if (armed.has(slug)) {
        const data = JSON.stringify({ robotCode: 'fixture-dingtalk', conversationType: '2', conversationId: 'ding-group', msgId: 'ding-123',
          senderStaffId: 'ding-owner', createAt: Date.now(), msgtype: 'file', content: { fileName: 'fixture-dingtalk.csv', downloadCode: 'ding-original' } });
        for (const messageId of ['ding-first', 'ding-duplicate']) send({ type: 'CALLBACK', headers: { topic, messageId }, data });
      }
    } else if (slug === 'qqbot') {
      send({ op: 10, d: { heartbeat_interval: 1000 } });
      handle(async frame => {
        if (frame.op === 1) { send({ op: 11 }); return; }
        assert.equal(frame.d.token, 'QQBot fixture-qqbot-token');
        if (frame.op === 6) {
          assert.deepEqual([frame.d.session_id, frame.d.seq], ['qq-session', 3]);
          await report(slug, { method: 'resume', sequence: frame.d.seq });
          send({ op: 0, t: 'RESUMED', s: 4, d: {} });
          return;
        }
        assert.equal(frame.op, 2);
        assert.equal(frame.d.intents, 1 << 25);
        qqSocket = socket;
        send({ op: 0, t: 'READY', s: 1, d: { session_id: 'qq-session' } });
        if (armed.has(slug)) {
          const d = { id: 'qq-123', group_openid: 'qq-group', timestamp: new Date().toISOString(), author: { member_openid: 'qq-owner' },
            attachments: [{ url: 'https://multimedia.nt.qq.com.cn/qq-original', filename: 'fixture-qqbot.csv', content_type: 'text/csv' }] };
          for (const s of [2, 3]) send({ op: 0, t: 'GROUP_AT_MESSAGE_CREATE', s, d });
        }
      });
    } else socket.close(1008, 'unexpected fixture endpoint');
  });
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    arm(slug) { armed.add(slug); },
    reconnectQQ() { qqSocket.send(JSON.stringify({ op: 7, d: null })); },
    async close() {
      for (const client of clients) client.terminate();
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
