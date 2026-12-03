import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { WebSocketServer } from 'ws';

const appId = 'fd1921de-0509-4247-8a53-7e941c467dc8', tenantId = 'a1d198f3-33c1-4fe4-8a6d-af1ff671ee1f';
const metaAppSecret = 'fixture-meta-app-secret';
const phoneId = '1020304050', whatsappChat = 'US.13491208655302741918';
const teamsChat = '19:fixture@thread.tacv2;messageid=220', teamsService = 'https://smba.trafficmanager.net/amer/';
const caption = slug => 'Fixture ' + slug + ' original';
export const fileName = slug => 'fixture-' + slug + (slug === 'whatsapp' ? '.txt' : '.csv');
export const original = slug => 'source,total\n' + slug + ',41\n';
const fixtureFile = slug => ({ id: slug + '-file', filename: fileName(slug) });

export function overseasChannels(webhook) {
  const channel = (slug, name, fields, filter, expected) => ({ slug, name, fields, filter, caption: caption(slug), expected: {
    text: 'Here is your ' + slug + ' result.', ...expected,
  } });
  return [
    channel('slack', 'Slack', { 'Bot token': 'xoxb-fixture', 'App-level token': 'xapp-fixture' }, { chatId: 'C-fixture' },
      { route: 'C-fixture', replyTo: '1744141338.199923' }),
    channel('discord', 'Discord', { 'Bot token': 'fixture-discord-token' }, { chatId: 'discord-thread' },
      { route: 'discord-thread', replyTo: 'discord-message' }),
    channel('matrix', 'Matrix', { 'Homeserver URL': 'https://matrix.fixture.invalid', 'Access token': 'fixture-matrix-token' },
      { chatId: '!fixture:example.test', threadId: '$matrix-thread' },
      { route: '!fixture:example.test', replyTo: '$matrix-message', thread: '$matrix-thread' }),
    channel('signal', 'Signal', { 'Local bridge URL': webhook.signal, 'Linked account': '+15550001000' }, { chatType: 'group' },
      { route: 'group.' + Buffer.from('Z3JvdXAtZml4dHVyZQ==').toString('base64') }),
    channel('imessage', 'iMessage', { 'BlueBubbles URL': 'https://blue.fixture.invalid', 'BlueBubbles password': 'fixture-blue-password' },
      { chatId: 'iMessage;+;fixture' }, { route: 'iMessage;+;fixture' }),
    channel('teams', 'Microsoft Teams', { 'Application ID': appId, 'Tenant ID': tenantId, 'Client secret': 'fixture-teams-secret',
      'Local webhook port': String(webhook.teams), 'SharePoint drive ID': 'fixture-drive', 'SharePoint folder item ID': 'fixture-folder' },
      { chatId: teamsChat, threadId: '220' }, { route: teamsChat, replyTo: '220' }),
    channel('whatsapp', 'WhatsApp Business', { 'Business phone number ID': phoneId, 'Access token': 'fixture-whatsapp-token',
      'Meta app secret': metaAppSecret, 'Webhook verify token': 'fixture-meta-verify', 'Local webhook port': String(webhook.whatsapp) },
      { chatId: whatsappChat }, { route: whatsappChat, replyTo: 'wamid.fixture' }),
  ];
}

async function localPort() {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export async function startOverseasGateway(log) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'teams-fixture', endorsements: ['msteams'] };
  const auth = (claims = {}, keyId = key.kid) => {
    const now = Math.floor(Date.now() / 1000), encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const body = encode({ kid: keyId, alg: 'RS256' }) + '.' + encode({
      iss: 'https://api.botframework.com', aud: appId, nbf: now - 1, exp: now + 600, serviceurl: teamsService, ...claims,
    });
    return 'Bearer ' + body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  };
  const timers = new Set();
  const shortly = action => {
    const timer = setTimeout(() => { timers.delete(timer); action(); }, 200);
    timers.add(timer);
  };
  let discordSocket;
  server.on('connection', (socket, req) => {
    const slug = req.url.split('?')[0].split('/')[1];
    const send = value => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(value)); };
    socket.on('error', () => {});
    if (slug === 'slack') {
      send({ type: 'hello' });
      shortly(() => {
        const ts = String(Date.now() / 1000), event = { type: 'message', ts, channel: 'C-fixture', channel_type: 'channel',
          thread_ts: '1744141338.199923', user: 'U-fixture', text: caption(slug), files: [{ ...fixtureFile(slug), name: fileName(slug),
            url_private_download: 'https://files.slack.com/fixture-original' }] };
        for (const envelope_id of ['slack-first', 'slack-duplicate']) send({ envelope_id, type: 'events_api',
          payload: { team_id: 'T-fixture', event } });
      });
      socket.on('message', data => { void appendFile(log, JSON.stringify({ provider: slug, method: 'ack', id: JSON.parse(data).envelope_id }) + '\n'); });
    } else if (slug === 'discord') {
      discordSocket = socket;
      send({ op: 10, d: { heartbeat_interval: 500 } });
      socket.on('message', raw => {
        const { op, d } = JSON.parse(raw);
        if (op === 1) send({ op: 11 });
        if (op === 2) {
          assert.equal(d.token, 'fixture-discord-token');
          assert.ok(d.intents & 1 << 15);
          send({ op: 0, t: 'READY', s: 1, d: { session_id: 'discord-session', resume_gateway_url: 'wss://fixture.discord.gg' } });
          shortly(() => send({ op: 0, t: 'MESSAGE_CREATE', s: 2, d: { id: 'discord-message', channel_id: 'discord-thread', guild_id: 'discord-server',
            author: { id: 'discord-sender' }, content: caption(slug), type: 0, timestamp: new Date().toISOString(),
            attachments: [{ ...fixtureFile(slug), url: 'https://cdn.discordapp.com/fixture-original' }],
          } }));
        }
        if (op === 6) {
          void appendFile(log, JSON.stringify({ provider: slug, method: 'resume', sequence: d.seq }) + '\n');
          send({ op: 0, t: 'RESUMED', s: d.seq + 1, d: {} });
        }
      });
    } else if (slug === 'v1') {
      shortly(() => send({ account: '+15550001000', envelope: {
        sourceUuid: '716daa32-0cb8-4563-a877-165bfa45c463', dataMessage: { message: caption('signal'), timestamp: Date.now(),
          groupInfo: { groupId: 'Z3JvdXAtZml4dHVyZQ==' }, attachments: [{ ...fixtureFile('signal'), contentType: 'text/csv' }] },
      } }));
    }
  });
  const teams = await localPort(), whatsapp = await localPort();
  const signal = 'http://127.0.0.1:' + server.address().port;
  const endpoints = { teams, whatsapp, signal };
  return {
    jwks: JSON.stringify({ keys: [key] }), gateway: signal.replace('http:', 'ws:'), signal,
    channels: overseasChannels(endpoints),
    url: slug => 'http://127.0.0.1:' + endpoints[slug] + '/webhook',
    disconnectDiscord: () => discordSocket?.terminate(),
    signed(slug) {
      if (slug === 'teams') {
        const body = { type: 'message', channelId: 'msteams', id: '221', replyToId: '220', serviceUrl: teamsService,
          timestamp: new Date().toISOString(), channelData: { tenant: { id: tenantId } }, text: caption(slug),
          from: { id: '29:fixture-user' }, recipient: { id: '28:fixture-bot' },
          conversation: { id: teamsChat, conversationType: 'channel' },
          attachments: [{ name: fileName(slug), contentType: 'image/png',
            contentUrl: 'https://smba.trafficmanager.net/amer/fixture-original' }] };
        return { body, headers: { authorization: auth() }, forged: { authorization: auth({ serviceurl: teamsService + 'forged' }) } };
      }
      const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: phoneId }, messages: [{ id: 'wamid.fixture', from_user_id: whatsappChat, timestamp: String(Math.floor(Date.now() / 1000)),
          type: 'document', document: { id: 'whatsapp-media', caption: caption(slug), filename: fileName(slug), mime_type: 'text/plain' } }],
      } }] }] };
      const signature = createHmac('sha256', metaAppSecret).update(JSON.stringify(body)).digest('hex');
      return { body, headers: { 'x-hub-signature-256': 'sha256=' + signature }, forged: { 'x-hub-signature-256': 'sha256=' + '00'.repeat(32) } };
    },
    async close() {
      for (const timer of timers) clearTimeout(timer);
      for (const socket of server.clients) socket.terminate();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
