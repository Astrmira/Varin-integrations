const assert = require('node:assert/strict');
const { appendFile } = require('node:fs/promises');
const { setTimeout: wait } = require('node:timers/promises');

const gateway = process.env.INTEGRATIONS_OVERSEAS_GATEWAY;
if (gateway && globalThis.WebSocket) {
  const Actual = globalThis.WebSocket;
  const paths = { 'wss-primary.slack.com': 'slack', 'fixture.discord.gg': 'discord' };
  globalThis.WebSocket = class extends Actual {
    constructor(input, protocols) {
      const url = new URL(input);
      const slug = paths[url.hostname];
      super(slug ? gateway + '/' + slug + url.search : input, protocols);
    }
  };
}

const original = slug => 'source,total\n' + slug + ',41\n';
const mime = slug => slug === 'whatsapp' ? 'text/plain' : 'text/csv';
const fileName = slug => 'fixture-' + slug + (slug === 'whatsapp' ? '.txt' : '.csv');
const fixtureCaption = slug => 'Fixture ' + slug + ' original';
const download = slug => new Response(original(slug), { headers: { 'Content-Type': mime(slug), 'Content-Disposition': 'attachment; filename="' + fileName(slug) + '"' } });
const report = (provider, item) => appendFile(process.env.INTEGRATIONS_TEST_MESSAGING_LOG, JSON.stringify({ provider, ...item }) + '\n');
const upload = async (provider, field) => {
  assert.equal(field.name, fileName(provider));
  await report(provider, { method: 'upload', contents: await field.text() });
};
let blueAt;
let nextReceipt = 0;
const receipt = slug => slug + '-receipt-' + ++nextReceipt;

module.exports = async function overseasProvider(url, init) {
  if (!gateway) return;
  const token = new Headers(init.headers).get('authorization');
  const p = url.pathname;
  if (url.hostname === 'slack.com') {
    const method = p.split('/').at(-1);
    assert.equal(token, method === 'apps.connections.open' ? 'Bearer xapp-fixture' : 'Bearer xoxb-fixture');
    if (method === 'auth.test') return Response.json({ ok: true, team_id: 'T-fixture', bot_id: 'B-fixture' });
    if (method === 'apps.connections.open') return Response.json({ ok: true, url: 'wss://wss-primary.slack.com/socket?ticket=fixture' });
    const body = JSON.parse(init.body);
    if (method === 'chat.postMessage') {
      await report('slack', { method: 'send', route: body.channel, replyTo: body.thread_ts, text: body.text });
      return Response.json({ ok: true, ts: receipt('slack') });
    }
    if (method === 'files.getUploadURLExternal') {
      assert.equal(body.filename, fileName('slack'));
      return Response.json({ ok: true, upload_url: 'https://files.slack.com/fixture-upload', file_id: 'slack-staged' });
    }
    if (method === 'files.completeUploadExternal') {
      assert.equal(body.files[0].title, fileName('slack'));
      await report('slack', { method: 'share', route: body.channel_id, replyTo: body.thread_ts });
      return Response.json({ ok: true, files: [{ id: 'slack-staged' }] });
    }
  }
  if (url.hostname === 'files.slack.com') {
    if (p === '/fixture-original') { assert.equal(token, 'Bearer xoxb-fixture'); return download('slack'); }
    assert.equal(token, null);
    await report('slack', { method: 'upload', contents: Buffer.from(init.body).toString() });
    return new Response('OK');
  }
  if (url.hostname === 'discord.com') {
    assert.equal(token, 'Bot fixture-discord-token');
    if (p === '/api/v10/gateway/bot') return Response.json({ url: 'wss://fixture.discord.gg' });
    if (p === '/api/v10/users/@me') return Response.json({ id: 'discord-bot', bot: true });
    const file = init.body instanceof FormData;
    const body = JSON.parse(file ? init.body.get('payload_json') : init.body);
    assert.equal(body.enforce_nonce, true);
    assert.deepEqual(body.allowed_mentions.parse, []);
    const target = { route: p.split('/')[4], replyTo: body.message_reference.message_id };
    if (file) {
      await upload('discord', init.body.get('files[0]'));
      await report('discord', { method: 'share', ...target });
    } else await report('discord', { method: 'send', ...target, text: body.content });
    return Response.json({ id: receipt('discord') });
  }
  if (url.hostname === 'cdn.discordapp.com') { assert.equal(token, null); return download('discord'); }
  if (url.hostname === 'matrix.fixture.invalid') {
    assert.equal(token, 'Bearer fixture-matrix-token');
    if (p.endsWith('/whoami')) return Response.json({ user_id: '@fixture-bot:example.test' });
    if (p.endsWith('/sync')) {
      await wait(400, undefined, { signal: init.signal });
      const since = url.searchParams.get('since');
      if (!since) return Response.json({ next_batch: 'matrix-start' });
      if (since === 'matrix-start') return Response.json({ next_batch: 'matrix-done', rooms: { join: { '!fixture:example.test': {
        timeline: { events: [{ type: 'm.room.message', event_id: '$matrix-message', sender: '@fixture:example.test', origin_server_ts: Date.now(),
          content: { msgtype: 'm.file', body: fixtureCaption('matrix'), filename: fileName('matrix'), url: 'mxc://example.test/matrix-original',
            'm.relates_to': { rel_type: 'm.thread', event_id: '$matrix-thread' } } }] },
      } } } });
      return Response.json({ next_batch: 'matrix-done' });
    }
    if (p === '/_matrix/client/v1/media/download/example.test/matrix-original') return download('matrix');
    if (p.endsWith('/upload')) {
      assert.equal(url.searchParams.get('filename'), fileName('matrix'));
      await report('matrix', { method: 'upload', contents: Buffer.from(init.body).toString() });
      return Response.json({ content_uri: 'mxc://example.test/matrix-upload' });
    }
    const body = JSON.parse(init.body), relation = body['m.relates_to'];
    const target = { route: decodeURIComponent(p.split('/')[5]), replyTo: relation['m.in_reply_to'].event_id, thread: relation.event_id };
    await report('matrix', body.msgtype === 'm.file' ? { method: 'share', ...target } : { method: 'send', ...target, text: body.body });
    return Response.json({ event_id: receipt('matrix') });
  }
  if (url.origin === process.env.INTEGRATIONS_OVERSEAS_SIGNAL) {
    if (p === '/v1/accounts') return Response.json([{ number: '+15550001000' }]);
    if (p === '/v1/attachments/signal-file') return download('signal');
    if (p === '/v2/send') {
      const body = JSON.parse(init.body), route = body.recipients[0];
      assert.equal(body.number, '+15550001000');
      if (body.base64_attachments) {
        const [data, base64] = body.base64_attachments[0].split(',');
        assert.equal(data, 'data:text/csv;filename=fixture-signal.csv;base64');
        await report('signal', { method: 'upload', contents: Buffer.from(base64, 'base64').toString() });
        await report('signal', { method: 'share', route });
      } else await report('signal', { method: 'send', route, text: body.message });
      return Response.json({ timestamp: Date.now() });
    }
  }
  if (url.hostname === 'blue.fixture.invalid') {
    assert.equal(url.searchParams.get('guid'), 'fixture-blue-password');
    if (p.endsWith('/query')) {
      const query = JSON.parse(init.body);
      if (!query.before) return Response.json({ data: [] });
      assert.deepEqual(query.with, ['chat', 'attachment']);
      blueAt ??= Math.max(query.before - 1, query.after + 1);
      return Response.json({ status: 200, data: query.after <= blueAt && blueAt < query.before ? [{ guid: 'blue-message', dateCreated: blueAt,
        text: fixtureCaption('imessage'), handle: { address: 'fixture@example.test' }, chats: [{ guid: 'iMessage;+;fixture' }],
        attachments: [{ guid: 'blue-attachment', transferName: fileName('imessage'), mimeType: mime('imessage') }],
      }] : [] });
    }
    if (p.endsWith('/download')) return download('imessage');
    if (p.endsWith('/attachment')) {
      assert.equal(init.body.get('method'), 'apple-script');
      await upload('imessage', init.body.get('attachment'));
      await report('imessage', { method: 'share', route: init.body.get('chatGuid') });
    } else {
      const body = JSON.parse(init.body);
      assert.equal(body.method, 'apple-script');
      await report('imessage', { method: 'send', route: body.chatGuid, text: body.message });
    }
    return Response.json({ status: 200, data: { guid: receipt('imessage') } });
  }
  if (url.hostname === 'login.microsoftonline.com') {
    assert.equal(init.body.get('client_secret'), 'fixture-teams-secret');
    return Response.json({ access_token: init.body.get('scope').includes('graph') ? 'fixture-graph-token' : 'fixture-connector-token', expires_in: 3600 });
  }
  if (url.hostname === 'login.botframework.com') return new Response(process.env.INTEGRATIONS_OVERSEAS_JWKS, { headers: { 'Content-Type': 'application/json' } });
  if (url.hostname === 'smba.trafficmanager.net') {
    assert.equal(token, 'Bearer fixture-connector-token');
    if (p.endsWith('/fixture-original')) return download('teams');
    const body = JSON.parse(init.body);
    assert.equal(body.from.id, '28:fixture-bot');
    assert.equal(decodeURIComponent(p.split('/').at(-1)), body.replyToId);
    const target = { route: body.conversation.id, replyTo: body.replyToId };
    if (body.textFormat === 'markdown') {
      assert.match(body.text, /fixture-teams\.csv.*fixture\.sharepoint\.com/);
      await report('teams', { method: 'share', ...target });
    } else await report('teams', { method: 'send', text: body.text, ...target });
    return Response.json({ id: receipt('teams') });
  }
  if (url.hostname === 'graph.microsoft.com') {
    assert.equal(token, 'Bearer fixture-graph-token');
    if (p.endsWith('/createUploadSession')) return Response.json({ uploadUrl: 'https://fixture.sharepoint.com/teams-upload?signed=1' });
    return Response.json({ id: 'fixture-folder', folder: {} });
  }
  if (url.hostname === 'fixture.sharepoint.com') {
    assert.equal(token, null);
    assert.equal(new Headers(init.headers).get('content-range'), 'bytes 0-' + (original('teams').length - 1) + '/' + original('teams').length);
    await report('teams', { method: 'upload', contents: Buffer.from(init.body).toString() });
    return Response.json({ id: 'teams-file', webUrl: 'https://fixture.sharepoint.com/fixture-teams.csv' }, { status: 201 });
  }
  if (url.hostname === 'graph.facebook.com') {
    assert.equal(token, 'Bearer fixture-whatsapp-token');
    if (p.endsWith('/whatsapp-media')) return Response.json({ url: 'https://lookaside.fbsbx.com/fixture-original', mime_type: 'text/plain' });
    if (p.endsWith('/media')) {
      await upload('whatsapp', init.body.get('file'));
      return Response.json({ id: 'whatsapp-out' });
    }
    if (p.endsWith('/messages')) {
      const body = JSON.parse(init.body), target = { route: body.recipient, replyTo: body.context.message_id };
      assert.equal(body.to, undefined);
      if (body.type === 'document') {
        assert.deepEqual(body.document, { id: 'whatsapp-out', filename: fileName('whatsapp') });
        await report('whatsapp', { method: 'share', ...target });
      } else await report('whatsapp', { method: 'send', text: body.text.body, ...target });
      return Response.json({ messages: [{ id: receipt('whatsapp') }] });
    }
    return Response.json({ id: '1020304050', display_phone_number: '+1 555 000 1001' });
  }
  if (url.hostname === 'lookaside.fbsbx.com') { assert.equal(token, 'Bearer fixture-whatsapp-token'); return download('whatsapp'); }
};
