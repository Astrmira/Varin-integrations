// Injected only into the isolated test Application Host and its plugin brokers.
const { appendFile } = require('node:fs/promises');
const { createRequire } = require('node:module');
const { join } = require('node:path');
const messagingProvider = require('./messaging-provider-fixture.cjs');
const enterpriseProvider = require('./enterprise-network-fixture.cjs');
const overseasProvider = require('./overseas-network-fixture.cjs');
const officeProvider = require('./office-provider-fixture.cjs');
const workProvider = require('./work-provider-fixture.cjs').provider;
const mcpProvider = require('./mcp-provider-fixture.cjs');
const realFetch = globalThis.fetch;
if (process.env.INTEGRATIONS_TEST_HOST_VERSION) {
  const fs = require('node:fs');
  const { resolve } = require('node:path');
  const metadata = resolve(process.env.INTEGRATIONS_TEST_VARIN_SOURCE, 'packages/web/package.json');
  const read = fs.readFileSync;
  fs.readFileSync = (file, options) => {
    const content = read(file, options);
    if (typeof file !== 'string' || resolve(file) !== metadata || typeof content !== 'string') return content;
    return JSON.stringify({ ...JSON.parse(content), version: process.env.INTEGRATIONS_TEST_HOST_VERSION });
  };
}
if (process.env.INTEGRATIONS_TEST_MCP) {
  // The MCP owner uses Undici directly through the transport policy.
  const undici = createRequire(join(process.env.INTEGRATIONS_TEST_VARIN_SOURCE, 'packages/web/package.json'))('undici');
  const fetch = undici.fetch;
  undici.fetch = async (input, init = {}) => await mcpProvider(new URL(input.url ?? input), init) ?? fetch(input, init);
}
let mailAt;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const mcp = await mcpProvider(url, init);
  if (mcp) return mcp;
  const work = await workProvider(url, init);
  if (work) return work;
  const messaging = await messagingProvider(url, init);
  if (messaging) return messaging;
  const enterprise = await enterpriseProvider(url, init);
  if (enterprise) return enterprise;
  const overseas = await overseasProvider(url, init);
  if (overseas) return overseas;
  const office = await officeProvider(url, init);
  if (office) return office;
  if (url.origin === 'https://open.feishu.cn' || url.origin === 'https://open.larksuite.com') {
    if (url.pathname.endsWith('/tenant_access_token/internal')) {
      const body = JSON.parse(init.body);
      if (body.app_id !== 'fixture-app' || body.app_secret !== 'fixture-secret') return Response.json({ code: 1 });
      return Response.json({ code: 0, tenant_access_token: 'feishu-fixture-token', expire: 7200 });
    }
    if (init.headers?.Authorization !== 'Bearer feishu-fixture-token') throw new Error('Fixture received an unexpected Feishu credential.');
    if (url.pathname.endsWith('/im/v1/chats')) return Response.json({ code: 0, data: { items: [{ chat_id: 'oc_fixture', name: 'Sample team' }] } });
    if (url.pathname.endsWith('/im/v1/messages')) {
      const body = JSON.parse(init.body);
      await appendFile(process.env.INTEGRATIONS_TEST_FEISHU_LOG, JSON.stringify(body) + '\n');
      return Response.json({ code: 0, data: { message_id: 'om_fixture' } });
    }
    throw new Error('Unexpected request to the Feishu fixture.');
  }
  if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') {
    if (init.body?.get('code') !== 'fixture-code') throw new Error('Fixture received an unexpected Google code.');
    return Response.json({ access_token: 'google-fixture-token', refresh_token: 'google-fixture-refresh', expires_in: 3600 });
  }
  if (url.origin === 'https://openidconnect.googleapis.com') return Response.json({ sub: 'fixture-google-owner' });
  if (url.origin === 'https://gmail.googleapis.com') {
    if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: 'fixture@example.test', historyId: '100' });
    if (url.pathname.endsWith('/labels')) return Response.json({ labels: [{ id: 'Label_123', name: 'Varin originals', type: 'user' }] });
    if (url.pathname.endsWith('/history')) {
      mailAt ??= Date.now();
      return Response.json({ historyId: '101', history: url.searchParams.get('startHistoryId') === '100' ? [
        { id: '101', messagesAdded: [{ message: { id: 'fixture-mail' } }] },
      ] : [] });
    }
    if (url.pathname.endsWith('/messages/fixture-mail')) return Response.json({ id: 'fixture-mail', threadId: 'fixture-mail-thread', labelIds: ['Label_123', 'INBOX'],
      internalDate: String(mailAt), payload: { headers: [{ name: 'Subject', value: 'Mail for the inbox watch' },
        { name: 'From', value: 'Customer <customer@example.test>' }], parts: [{ partId: '1', filename: 'requested-original.csv',
        mimeType: 'text/csv', body: { attachmentId: 'fixture-attachment' } }] } });
    if (url.pathname.endsWith('/attachments/fixture-attachment')) return Response.json({ data: Buffer.from('name,total\nfixture,1\n').toString('base64url') });
    throw new Error('Unexpected request to the Gmail fixture.');
  }
  return realFetch(input, init);
};
