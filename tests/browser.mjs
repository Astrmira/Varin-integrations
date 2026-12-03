import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { enterpriseBytes, startEnterpriseGateway } from './enterprise-gateway.mjs';
import { fileName as overseasFile, original as overseasBytes, startOverseasGateway } from './overseas-gateway.mjs';
import { mailServers, original as imapOriginal, subject as imapSubject } from './mail-servers.mjs';
import work from './work-provider-fixture.cjs';

const root = path.resolve(import.meta.dirname, '..');
const varin = path.resolve(process.env.VARIN_SOURCE ?? path.join(root, '..', 'Varin'));
const suite = process.argv[2] ?? 'all';
const suites = ['messaging', 'enterprise', 'overseas', 'legacy', 'office', 'work', 'mcp'];
if (suite === 'all') {
  for (const group of suites) {
    const child = spawn(process.execPath, [import.meta.filename, group], { stdio: 'inherit', windowsHide: true });
    const [status] = await once(child, 'exit');
    if (status !== 0) process.exit(status ?? 1);
  }
  process.exit(0);
}
assert.ok(suite === 'chat' || suites.includes(suite), 'Select chat, all, messaging, enterprise, overseas, legacy, office, work, or mcp.');
const requireVarin = createRequire(path.join(varin, 'package.json'));
const { chromium, expect } = requireVarin('@playwright/test');
const { releaseProject } = await import(pathToFileURL(path.join(varin, 'packages/extension-cli/dist/release.js')).href);
const { startProvider } = await import(pathToFileURL(path.join(varin, 'tests/browser/provider.mjs')).href);
const { stopChildTree } = await import(pathToFileURL(path.join(varin, 'scripts/dev-startup.mjs')).href);
const harness = await mkdtemp(path.join(tmpdir(), 'varin-integrations-e2e-'));
const data = path.join(harness, 'data'), workspace = path.join(harness, 'workspace');
const feishuLog = path.join(harness, 'feishu.jsonl');
const messagingLog = path.join(harness, 'messaging.jsonl');
const workLog = path.join(harness, 'work.jsonl');
const mcpLog = path.join(harness, 'mcp.jsonl');
const runLegacy = suite === 'legacy';
const runOffice = suite === 'office';
const runWork = suite === 'work';
const runMcp = suite === 'mcp';
const runPersonal = suite === 'chat' || suite === 'messaging';
const runEnterprise = suite === 'chat' || suite === 'enterprise';
const runOverseas = suite === 'chat' || suite === 'overseas';
const password = 'local-integrations-fixture';
const kernelName = process.platform === 'win32' ? 'varin-kernel.exe' : 'varin-kernel';
const debug = path.join(varin, 'kernel', 'target', 'debug', kernelName);
const release = path.join(varin, 'artifacts', 'build', `kernel-${process.platform}-${process.arch}`, kernelName);
const kernel = process.env.VARIN_KERNEL_PATH ?? await access(debug).then(() => debug, () => release);
const log = [];
let provider, enterprise, overseas, office, host, browser, page;

try {
  await Promise.all([mkdir(data), mkdir(workspace)]);
  provider = await startProvider();
  if (runEnterprise) enterprise = await startEnterpriseGateway(WebSocketServer, messagingLog);
  if (runOverseas) overseas = await startOverseasGateway(messagingLog);
  if (runOffice) {
    office = await mailServers();
    await writeFile(path.join(harness, 'mail-ca.pem'), office.certificate);
  }
  const prompt = 'Set up integration fixture delivery';
  const later = 'A new integration fixture task';
  provider.respond(prompt, ({ input, event }) => {
    if (input.messages.at(-1)?.role === 'tool') { event({ content: 'Fixture rule saved.' }); return; }
    event({ tool_calls: [{ index: 0, id: 'call_fixture', type: 'function', function: { name: 'tool_invoke', arguments: JSON.stringify({
      name: 'feishu_deliver', arguments: { input: { target: { chatId: 'oc_fixture' } }, delivery: { mode: 'rule', connection: 'feishu:fixture-app' } },
    }) } }] });
    return 'tool_calls';
  });
  provider.respond(later, ({ event }) => event({ content: 'This is the final fixture delivery.' }));
  const personalChannels = [
    { slug: 'telegram', caption: 'Fixture Telegram original', target: { chatId: '-99001', messageId: 115, topicId: 15 },
      filter: { senderId: '81001', chatId: '-99001', topicId: 15 } },
    { slug: 'wechat', caption: 'Fixture WeChat original', filter: { senderId: 'fixture@im.wechat' } },
  ];
  const enterpriseChannels = [
    { slug: 'wecom', name: 'WeCom', app: 'Bot ID', key: 'Secret', caption: 'Fixture WeCom original',
      filter: { senderId: 'wecom-owner', chatId: 'wecom-group' } },
    { slug: 'dingtalk', name: 'DingTalk', app: 'Client ID', key: 'Client Secret', caption: 'Fixture DingTalk original',
      filter: { senderId: 'ding-owner', chatId: 'ding-group' } },
    { slug: 'qqbot', name: 'QQ Bot', app: 'App ID', key: 'App Secret', caption: 'Fixture QQ original',
      filter: { senderId: 'qq-owner', chatId: 'qq-group' } },
  ];
  const officeChannels = [
    { slug: 'mail', caption: imapSubject, filter: { folder: 'INBOX', senderId: 'sender@example.test' } },
    { slug: 'microsoft-365', toolPrefix: 'outlook', caption: 'Fixture Outlook original', filter: { folder: 'inbox', senderId: 'sender@example.test' } },
  ];
  const deliveryTool = channel => (channel.toolPrefix ?? channel.slug) + '_deliver';
  const channels = [...(runPersonal ? personalChannels : []), ...(runEnterprise ? enterpriseChannels : []), ...(overseas?.channels ?? []),
    ...(runOffice ? officeChannels : [])];
  for (const channel of channels) provider.respond(channel.caption, ({ input, event }) => {
    channel.modelCalls = (channel.modelCalls ?? 0) + 1;
    const transcript = JSON.stringify(input.messages);
    assert.doesNotMatch(transcript, /wechat-secret-context|stranger-secret|wechat-fixture-token|74001:fixture-token|fixture-enterprise-secret|ding-media-token|fixture-qqbot-token|dingtalk-ticket/);
    assert.doesNotMatch(transcript, /xoxb-fixture|xapp-fixture|fixture-(?:discord-token|matrix-token|blue-password|teams-secret|connector-token|meta-app-secret|whatsapp-token)/);
    assert.doesNotMatch(transcript, /fixture-(?:app-password|outlook-token|calendar-password)/);
    if (input.messages.at(-1)?.role === 'tool' && channel.deliveryRequested) {
      channel.toolResult = input.messages.at(-1).content;
      event({ content: `Here is your ${channel.slug} result.` });
      return;
    }
    const file = transcript.match(/\bfile:[A-Za-z0-9_-]+/)?.[0];
    if (!file && !channel.historyRequested) {
      channel.historyRequested = true;
      event({ tool_calls: [{ index: 0, id: `read_${channel.slug}`, type: 'function', function: { name: 'read_thread',
        arguments: JSON.stringify({ threadId: channel.threadId, branchId: channel.branchId, query: { kind: 'recent', limit: 10 } }),
      } }] });
      return 'tool_calls';
    }
    const source = input.messages.at(-1);
    if (!file && source?.role === 'tool' && !channel.fileRequested) {
      const rows = JSON.parse(String(source.content)).content?.page?.items ?? [];
      const attachment = rows.flatMap(row => row.attachments ?? []).find(item => item.filename === overseasFile(channel.slug));
      assert.ok(attachment, 'Varin history did not expose the original event attachment.');
      const nativeEvent = rows.flatMap(row => row.body?.content?.output?.data?.events ?? []).find(fact => fact.data?.replyTarget);
      assert.ok(nativeEvent, 'Varin history did not expose the original reply target.');
      channel.target = nativeEvent.data.replyTarget;
      channel.fileRequested = true;
      event({ tool_calls: [{ index: 0, id: `file_${channel.slug}`, type: 'function', function: { name: 'file_read',
        arguments: JSON.stringify({ ref: attachment.ref }),
      } }] });
      return 'tool_calls';
    }
    if (!file) channel.fileResult = String(source?.content).slice(0, 3000);
    const ticket = transcript.replaceAll('\\"', '"').match(/"replyTicket"\s*:\s*"([A-Za-z0-9_-]+)"/)?.[1];
    const target = channel.target ?? { peerId: channel.filter.senderId, replyTicket: ticket };
    if (channel.slug === 'wechat') assert.ok(target.replyTicket, 'Varin did not send the original WeChat reply target to the Bot.');
    channel.deliveryRequested = true;
    event({ tool_calls: [{ index: 0, id: `call_${channel.slug}`, type: 'function', function: { name: 'tool_invoke',
      arguments: JSON.stringify({ name: deliveryTool(channel),
        arguments: { input: { target }, delivery: { connection: channel.connectionId, ...(file && { artifacts: [file] }) } },
      }) } }] });
    return 'tool_calls';
  });
  const key = (...parts) => 'bot:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex');
  const catalogLookup = 'Look up the source with the official Context7 connection';
  const catalogReply = 'The official Context7 tool is ready in this conversation.';
  if (runMcp) provider.respond(catalogLookup, ({ input, event }) => {
    if (!input.tools?.some(tool => tool.function?.name === 'mcp_discover')) {
      event({ content: 'Official MCP lookup' }); return;
    }
    const source = input.messages.at(-1);
    if (String(source?.content).includes('The official connection returned a source.')) {
      event({ content: catalogReply }); return;
    }
    const result = source?.role === 'tool' ? JSON.parse(String(source.content)) : undefined;
    const tool = result?.content?.tools?.find(item => item.server === 'context7' && item.tool === 'lookup');
    if (result) assert.ok(tool, String(source.content));
    event({ tool_calls: [{ index: 0, id: tool ? 'catalog_call' : 'catalog_discover', type: 'function', function: {
      name: tool ? 'mcp_call' : 'mcp_discover',
      arguments: JSON.stringify(tool ? { server: tool.server, tool: tool.tool, schemaVersion: tool.schemaVersion, arguments: {} } : { server: 'context7' }),
    } }] });
    return 'tool_calls';
  });
  let lastWorkTool, workModelCalls = 0, noteFinished = false;
  const notePrompt = 'Create and reopen the project note';
  const noteText = 'The parser investigation is recorded.';
  if (runWork) {
    const notion = key('fixture-notion-owner', work.pageId);
    const todoist = key('fixture-todoist-owner', 'project-fixture');
    const feishu = key('feishu', 'fixture-app', 'folder-fixture');
    const description = [work.readme, work.issueUrl, 'https://www.notion.so/' + work.pageId, 'https://fixture.feishu.cn/docx/doc-fixture'].join('\n\n');
    const steps = [
      { name: 'notion_read', arguments: { connectionId: notion }, result: work.readme },
      { name: 'feishu_docs_read', arguments: { connectionId: feishu, ref: { path: [], id: 'doc-fixture' } }, result: 'The import is asynchronous.' },
      { name: 'todoist_create', arguments: { connectionId: todoist, title: 'Track the parser work', description }, result: 'parser-task' },
      { name: 'notion_append', arguments: { connectionId: notion, markdown: 'Task: https://app.todoist.com/app/task/parser-task' }, result: work.pageId },
      { name: 'github_deliver', arguments: { input: { number: 42 }, delivery: { connection: key('103', '176') } } },
    ];
    provider.respond(work.caption, ({ input, event }) => {
      if (!input.tools?.some(tool => tool.function?.name === 'tool_invoke')) {
        event({ content: 'Fixture project workflow' }); return;
      }
      workModelCalls++;
      assert.doesNotMatch(JSON.stringify(input.messages), /fixture-(?:github|notion|todoist)-key|feishu-fixture-token/);
      const latest = input.messages.at(-1), result = latest?.role === 'tool' ? JSON.parse(String(latest.content)) : undefined;
      const previous = result ? steps.findIndex(step => step.name === result.content?.name) : -1;
      if (result) {
        lastWorkTool = String(latest.content);
        assert.notEqual(previous, -1, lastWorkTool);
        const expected = steps[previous].result;
        if (expected) assert.ok(lastWorkTool.includes(expected), lastWorkTool);
      }
      const next = previous + 1;
      const current = steps[next];
      if (!current) { event({ content: work.finalAnswer }); return; }
      const { name, arguments: args } = current;
      event({ tool_calls: [{ index: 0, id: 'work_' + (next + 1), type: 'function', function: { name: 'tool_invoke',
        arguments: JSON.stringify({ name, arguments: args }) } }] });
      return 'tool_calls';
    });
    provider.respond(notePrompt, ({ input, event }) => {
      if (!input.tools?.some(tool => tool.function?.name === 'tool_invoke')) {
        event({ content: 'Project note' });
        return;
      }
      const args = { vault: 'Fixture vault', path: 'Parser #42.md' };
      const latest = input.messages.at(-1);
      const result = latest?.role === 'tool' ? JSON.parse(String(latest.content)) : null;
      const step = result?.content?.name === 'obsidian_read_note' ? 2 : result?.content?.name === 'obsidian_create_note' ? 1 : 0;
      if (step === 1) {
        assert.equal(result.outcome, 'succeeded', String(latest.content));
        assert.match(String(latest.content), /obsidian:\/\/open\?vault=Fixture%20vault&file=Parser%20%2342\.md/);
      } else if (step === 2) {
        assert.ok(String(latest.content).includes(noteText), String(latest.content));
        noteFinished = true;
        event({ content: 'The vault note is saved and readable.' });
        return;
      }
      const name = step === 0 ? 'obsidian_create_note' : 'obsidian_read_note';
      event({ tool_calls: [{ index: 0, id: 'note_' + step, type: 'function', function: { name: 'tool_invoke',
        arguments: JSON.stringify({ name, arguments: { ...args, ...(step === 0 && { markdown: noteText }) } }) } }] });
      return 'tool_calls';
    });
  }
  const settings = {
    'models.json': { channels: [{ id: 'fixture', name: 'Local fixture', enabled: true, type: 'openai-compatible', baseUrl: `${provider.url}/v1`,
      authentication: { kind: 'none' }, parameters: {}, models: [{ id: 'fixture-chat', name: 'Fixture Chat', enabled: true, operations: ['chat'] }] }] },
    'agent-settings.json': { defaultProvider: 'fixture', defaultModel: 'fixture-chat', harness: {
      permissions: { mode: 'normal', rules: [...channels.map(deliveryTool),
        ...(runWork ? ['notion_read', 'feishu_docs_read', 'todoist_create', 'notion_append', 'github_deliver',
          'obsidian_create_note', 'obsidian_read_note', 'file_write', 'file_read'] : [])]
        .map(tool => ({ tool, decision: 'allow' })) },
    } },
    'settings.json': { autoUpdateChecksEnabled: false, shortcutOverrides: { open_settings: 'mod+comma' },
      projects: [{ id: 'fixture-workspace', label: 'Fixture workspace', path: workspace }] },
  };
  await Promise.all(Object.entries(settings).map(([name, value]) => writeFile(path.join(data, name), JSON.stringify(value))));
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VARIN_|NODE_OPTIONS$|(?:GH|GITHUB)(?:_ENTERPRISE)?_TOKEN$)/i.test(name)));
  const preload = path.join(import.meta.dirname, 'provider-fixture.cjs').replaceAll('\\', '/');
  host = fork(path.join(varin, 'tests/browser/host-child.mjs'), [path.join(varin, 'packages/web/server/index.js')], {
    cwd: workspace, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: process.platform !== 'win32', windowsHide: true,
    env: { ...environment, NODE_OPTIONS: `--require "${preload}"`, GH_CONFIG_DIR: path.join(harness, 'github'),
      INTEGRATIONS_TEST_VARIN_SOURCE: varin,
      INTEGRATIONS_TEST_FEISHU_LOG: feishuLog, INTEGRATIONS_TEST_MESSAGING_LOG: messagingLog,
      ...(enterprise && { INTEGRATIONS_TEST_GATEWAY: enterprise.url }),
      ...(overseas && { INTEGRATIONS_OVERSEAS_GATEWAY: overseas.gateway, INTEGRATIONS_OVERSEAS_SIGNAL: overseas.signal,
        INTEGRATIONS_OVERSEAS_JWKS: overseas.jwks }),
      ...(office && { NODE_EXTRA_CA_CERTS: path.join(harness, 'mail-ca.pem'), INTEGRATIONS_TEST_OFFICE_LOG: messagingLog }),
      ...(runWork && { INTEGRATIONS_TEST_WORK_LOG: workLog }),
      ...(runMcp && { INTEGRATIONS_TEST_MCP: mcpLog }),
      VARIN_DATA_DIR: data, VARIN_WORKSPACE_ROOT: workspace, VARIN_WORKSPACE_LOCKDOWN: 'true', VARIN_UI_PASSWORD: password,
      VARIN_DIST_DIR: path.join(varin, 'artifacts/build/frontend'), VARIN_KERNEL_PATH: kernel },
  });
  for (const stream of [host.stdout, host.stderr]) stream.on('data', chunk => log.push(String(chunk)));
  const port = await new Promise((resolve, reject) => {
    host.on('message', message => { if (message?.type === 'varin:ready') resolve(message.port); });
    host.once('exit', code => reject(new Error(`Varin exited before readiness (${code})`)));
    host.once('error', reject);
  });
  const url = `http://127.0.0.1:${port}`;
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) log.push(`[browser] ${message.text()}\n`); });
  page.on('pageerror', error => log.push(`[browser] ${error.message}\n`));
  page.on('response', async response => {
    if (!response.url().startsWith(url + '/api/') || response.status() < 400) return;
    const body = await response.json().catch(() => ({}));
    log.push(`[browser API] ${new URL(response.url()).pathname} ${response.status()} ${body.code ?? ''} ${body.message ?? body.error ?? ''}\n`);
  });
  const login = await page.request.post(`${url}/auth/session`, { data: { password } });
  assert.ok(login.ok(), `Fixture sign-in failed: ${login.status()}`);
  await page.goto(url);
  const editor = page.locator('.cm-content[contenteditable="true"]');
  await expect(editor).toBeVisible({ timeout: 30_000 });

  async function API(segment, data, method = 'POST', headers = {}) {
    const response = await page.request.fetch(`${url}/api/varin/extensions/v1/${segment}`, { method, data, headers: { Origin: url, ...headers } });
    const body = await response.json();
    assert.ok(response.ok(), `${segment}: ${response.status()} ${JSON.stringify(body)}`);
    return body;
  }

  const projectPlugins = ['github', 'todoist', 'notion', 'feishu-docs', 'obsidian', 'google-workspace', 'microsoft-365'];
  for (const slug of [...(runLegacy ? ['feishu', 'google-workspace'] : []), ...(office ? ['caldav', 'google-workspace'] : []),
    ...(runWork ? projectPlugins : []), ...(runMcp ? ['github', 'google-workspace'] : []), ...channels.map(channel => channel.slug)]) {
    const manifest = JSON.parse(await readFile(path.join(root, 'plugins', slug, 'varin.extension.json'), 'utf8'));
    const { archive } = await releaseProject(path.join(root, 'plugins', slug), { output: path.join(harness, 'archives', slug) });
    const preview = await API('releases/preview-archive', await readFile(archive), 'POST', {
      'Content-Type': 'application/octet-stream', 'X-Varin-Archive-Name': encodeURIComponent(path.basename(archive)),
    });
    const { snapshot } = await API('catalog', undefined, 'GET');
    const installed = await API('releases/install', { previewId: preview.previewId, expectedHostId: snapshot.hostId, expectedRevision: snapshot.revision });
    const reviewed = await API('review-capabilities', { extensionId: manifest.id, expectedRevision: installed.revision,
      decisions: manifest.capabilities.host.map(capability => ({ capability, realm: 'host', granted: true })) });
    await API(`extensions/${manifest.id}/enabled`, { expectedRevision: reviewed.snapshot.revision, enabled: true }, 'PATCH');
  }
  await page.reload();
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('ControlOrMeta+Comma');
  async function configuration(target, id) {
    const navigation = target.getByRole('navigation', { name: 'Settings sections' });
    await navigation.getByRole('button', { name: 'Plugins', exact: true }).click();
    await target.getByRole('tab', { name: 'Installed', exact: true }).click();
    await target.getByRole('textbox', { name: 'Search plugins…' }).fill(id);
    try { await target.getByRole('button', { name: 'Configure', exact: true }).click({ timeout: 10_000 }); }
    catch (error) {
      await target.getByRole('button', { name: 'Inspect', exact: true }).click({ timeout: 2_000 }).catch(() => {});
      const state = await API('host-state', undefined, 'GET');
      log.push(JSON.stringify(state.catalog?.extensions?.find(extension => extension.manifest.id === id)?.actual));
      throw error;
    }
  }
  async function nativePost(path, data) {
    const response = await page.request.post(url + path, { data, headers: { Origin: url } });
    const body = await response.json();
    assert.ok(response.ok(), `${path}: ${response.status()} ${JSON.stringify(body)}`);
    return body;
  }
  async function createWatch(extensionId, sourceId, { filter, name, instruction, repeat }) {
    const { bot } = await nativePost('/api/harness/bots', { name });
    const { entry } = await nativePost(`/api/harness/bots/${bot.id}/entry`, {});
    const arrange = (method, extra = {}) => nativePost(`/api/threads/followup/${method}`, { ...entry, ...extra });
    const sources = await arrange('event-sources');
    const connection = sources.find(item => item.extensionId === extensionId && item.sourceId === sourceId)?.connections.find(item => item.available);
    assert.ok(connection, `No available ${extensionId}/${sourceId} connection.`);
    return { entry, arrange, connection, put: () => arrange('arrangement/put', { arrangement: { key: `watch-${sourceId}-${bot.id}`, botId: bot.id,
      threadId: entry.threadId, branchId: entry.branchId, name, instruction, repeat,
      source: { extensionId, sourceId, connectionId: connection.connectionId, accountId: connection.accountId }, filter, timing: { kind: 'immediate' },
    } }) };
  }
  async function occurrence(arrange, watch) {
    const first = (await arrange('occurrences', { followupId: watch.id })).occurrences[0];
    return first ? await arrange('occurrence', { followupId: watch.id, occurrenceId: first.id }) : null;
  }
  const readLog = file => readFile(file, 'utf8').then(raw => raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
    error => error.code === 'ENOENT' ? [] : Promise.reject(error));

  async function finishAuthorization(name, code, checkAuth = () => {}) {
    const link = page.getByRole('link', { name }), authorize = page.getByRole('button', { name: 'Authorize', exact: true });
    await expect(async () => {
      if (await link.isVisible()) return;
      if (await authorize.isEnabled({ timeout: 1600 })) await authorize.click({ timeout: 1600 });
      await expect(link, (await page.locator('.vi-status:visible').allTextContents()).join(' ')).toBeVisible({ timeout: 3000 });
    }).toPass({ timeout: 18_000 });
    const href = await link.getAttribute('href', { timeout: 15_000 });
    const authorization = new URL(href), callback = new URL(authorization.searchParams.get('redirect_uri'));
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    checkAuth(authorization.searchParams);
    callback.searchParams.set('state', authorization.searchParams.get('state'));
    callback.searchParams.set('code', code);
    await page.getByLabel('Callback address', { exact: true }).fill(callback.href);
    await page.getByRole('button', { name: 'Finish authorization', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({ timeout: 15_000 });
  }

  if (runMcp) {
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    const listing = name => page.getByRole('heading', { name, exact: true }).locator('xpath=../..');
    const install = name => listing(name).getByRole('button', { name: 'Connect MCP', exact: true }).click();
    const connect = () => page.getByRole('button', { name: 'Connect', exact: true }).click();
    const token = () => page.getByLabel('API key or access token', { exact: true });
    const openMarketplace = async () => {
      await nav.getByRole('button', { name: 'Plugins', exact: true }).click();
      await page.getByRole('textbox', { name: 'Search plugins', exact: false }).fill('');
    };
    const authorization = async () => {
      const link = page.getByRole('link', { name: 'Open sign-in page' });
      await expect(link).toBeVisible({ timeout: 15_000 });
      const browserUrl = new URL(await link.getAttribute('href'));
      const result = new URL(browserUrl.searchParams.get('redirect_uri'));
      result.searchParams.set('state', browserUrl.searchParams.get('state'));
      result.searchParams.set('code', 'catalog-fixture-code');
      await page.getByLabel('Paste callback URL or code', { exact: true }).fill(result.href);
      await page.getByRole('button', { name: 'Submit', exact: true }).click();
      await expect(page.getByText('lookup', { exact: true })).toBeVisible({ timeout: 18_000 });
      return browserUrl;
    };
    await page.getByRole('tablist', { name: 'Main navigation' }).getByRole('button', { name: 'Back', exact: true }).click();
    await editor.fill('Open a conversation for official integrations');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText('Browser regression', { exact: true })).toBeVisible({ timeout: 25_000 });
    await page.keyboard.press('ControlOrMeta+Comma');

    await nav.getByRole('button', { name: 'GitHub', exact: true }).click();
    await page.getByRole('button', { name: 'Open official MCP integration', exact: true }).click();
    await expect(token()).toBeVisible();
    await openMarketplace();
    await install('Context7');
    await token().fill('catalog-context-key');
    await connect();
    await expect(page.getByText('lookup', { exact: true })).toBeVisible({ timeout: 15_000 });
    const doc = await readFile(path.join(data, 'mcp.json'), 'utf8');
    assert.doesNotMatch(doc, /catalog-context-key/);
    await page.getByRole('button', { name: 'Use in this conversation', exact: true }).click();
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await editor.fill(catalogLookup);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await page.getByRole('button', { name: 'Allow once', exact: true }).click({ timeout: 18_000 });
    await expect(page.getByText(catalogReply, { exact: true })).toBeVisible({ timeout: 22_000 });
    assert.ok((await readLog(mcpLog)).some(event => event.action === 'lookup' && event.value === 'mcp.context7.com'));
    await page.keyboard.press('ControlOrMeta+Comma');
    await nav.getByRole('button', { name: 'MCP', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Official integrations', exact: true })).toHaveCount(0);
    await openMarketplace();
    await expect(listing('Context7').getByRole('button', { name: 'Manage connection', exact: true })).toBeVisible();
    await install('Notion');
    assert.equal((await authorization()).searchParams.get('client_id'), 'catalog-dynamic-fixture');

    await nav.getByRole('button', { name: 'Google Workspace', exact: true }).click();
    await page.getByRole('button', { name: 'Open official MCP integrations', exact: true }).click();
    await expect(page.getByText('Google Tasks', { exact: true })).toBeVisible();
    await expect(page.getByText('Context7', { exact: true })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await install('Google Tasks');
    const client = page.getByLabel('OAuth Client ID', { exact: true });
    await expect(client).toBeVisible();
    assert.ok(await client.evaluate(input => input.getBoundingClientRect().right <= innerWidth));
    await client.fill('catalog-google-fixture');
    await page.getByLabel('OAuth Client Secret', { exact: true }).fill('catalog-google-secret');
    await page.getByRole('button', { name: 'Connect and sign in', exact: true }).click();
    assert.match((await authorization()).searchParams.get('scope'), /googleapis\.com\/auth\/tasks\.readonly/);
    assert.doesNotMatch(await readFile(path.join(data, 'mcp.json'), 'utf8'), /catalog-google-secret/);
    assert.deepEqual((await readLog(mcpLog)).filter(event => event.action === 'oauth').map(event => event.value),
      ['catalog-dynamic-fixture', 'catalog-google-fixture']);
    await page.goto(`${url}/?varin-mcp=context7`);
    await listing('Context7').getByRole('button', { name: 'Manage connection', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'context7', exact: true })).toBeVisible();
    console.log('Verified marketplace MCP installation, API keys, OAuth discovery, Google client credentials, conversation refresh, plugin shortcuts and narrow Settings layout.');
  }

  if (runWork) {
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    async function connect(title, connection, values, mobile = false) {
      await nav.getByRole('button', { name: title, exact: true }).click();
      if (mobile) await page.setViewportSize({ width: 390, height: 844 });
      const visible = page.getByText(connection, { exact: true });
      await expect(async () => {
        if (await visible.isVisible()) return;
        for (const [label, value] of Object.entries({ 'Connection name': connection, ...values }))
          await page.getByLabel(label, { exact: true }).fill(value, { timeout: 2500 });
        await page.getByRole('button', { name: 'Connect', exact: true }).click({ timeout: 2500 });
        await expect(visible, (await page.locator('.vi-status:visible').allTextContents()).join(' ')).toBeVisible({ timeout: 3000 });
      }).toPass({ timeout: 18_000 });
    }
    await connect('GitHub', 'Fixture repository', { 'Repository (owner/repo)': 'fixture-team/fixture-project', 'Personal access token': 'fixture-github-key' });
    await connect('Todoist', 'Fixture tasks', { 'Project ID': 'project-fixture', 'Personal API token': 'fixture-todoist-key' });
    await connect('Notion', 'Fixture notes', { 'Root page link or ID': work.pageId, 'Notion integration token': 'fixture-notion-key' });
    await connect('Feishu & Lark Docs', 'Fixture design folder', {
      'Platform (feishu or lark)': 'feishu', 'App ID': 'fixture-app', 'App Secret': 'fixture-secret', 'Drive folder link or token': 'folder-fixture',
    }, true);
    assert.ok(await page.getByLabel('Drive folder link or token').evaluate(input => input.getBoundingClientRect().right <= innerWidth));
    await page.setViewportSize({ width: 1280, height: 900 });
    const field = name => page.getByLabel(name, { exact: true });
    await nav.getByRole('button', { name: 'Google Workspace', exact: true }).click();
    await page.getByRole('combobox', { name: 'Connection type', exact: true }).selectOption('drive');
    await field('Connection name').fill('Fixture Drive');
    await field('Drive folder link or ID').fill('google-project');
    await field('Desktop OAuth client JSON').fill(JSON.stringify({ installed: { client_id: 'fixture.apps.googleusercontent.com' } }));
    await page.getByRole('button', { name: 'Connect a Drive folder', exact: true }).click();
    await finishAuthorization('Open Google sign-in', 'fixture-code', params => {
      assert.match(params.get('scope'), /googleapis.com\/auth\/drive\.readonly/);
    });
    await page.getByRole('button', { name: 'Check folder', exact: true }).click();
    await expect(page.getByText('Reading Fixture Google folder', { exact: true })).toBeVisible();

    await nav.getByRole('button', { name: 'Microsoft 365', exact: true }).click();
    await field('Connection name').fill('Fixture OneDrive');
    await field('Application ID').fill('077c29ed-3026-4ee0-a8a5-312e9f78bc2d');
    await page.getByRole('combobox', { name: 'Connect', exact: true }).selectOption('drive');
    await field('OneDrive folder path').fill('Projects/Fixture');
    await page.getByRole('button', { name: 'Add connection', exact: true }).click();
    await finishAuthorization('Open Microsoft sign-in', 'ms-work-code', params => {
      const scope = params.get('scope');
      assert.match(scope, /\bFiles\.Read\b/);
      assert.doesNotMatch(scope, /\b(?:Mail|Calendars)\./);
    });
    await page.getByRole('button', { name: 'Check connection', exact: true }).click();
    await expect(page.getByText('Microsoft Graph accepted this connection.', { exact: true })).toBeVisible();

    await nav.getByRole('button', { name: 'Obsidian', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Obsidian link format' })).toBeVisible();

    const { entry, arrange, put } = await createWatch('astrmira.github', 'items', { name: 'Fixture project workflow', repeat: 'each', filter: { kind: 'issue', number: 42 },
      instruction: work.caption + '. Read the project materials, create a task, then return the result to the source issue.' });
    const watch = await put();
    const note = await nativePost('/api/threads/create', { key: 'obsidian-project' });
    const location = await nativePost('/api/threads/source/resolve', { ...note, resourceOwner: { kind: 'local' }, path: workspace });
    const prepared = await nativePost('/api/threads/source/prepare', { ...note, key: 'prepare-vault', resourceOwner: location.resourceOwner,
      workspaceId: location.workspaceId, mode: 'live_root', content: { mode: 'saved-files' }, captureScopes: [] });
    await nativePost('/api/threads/submit', { ...note, key: 'write-and-read-note', expectedHead: null,
      text: notePrompt, model: { providerId: 'fixture', modelId: 'fixture-chat' }, source: prepared.source });
    await expect.poll(() => noteFinished, { timeout: 30_000 }).toBe(true);
    assert.equal(await readFile(path.join(workspace, 'Parser #42.md'), 'utf8'), noteText);
    console.log('Verified Google Drive and OneDrive folder connections and an Obsidian note round-trip in the active Varin workspace.');

    try {
      await expect.poll(async () => JSON.stringify(await occurrence(arrange, watch)), { timeout: 65_000 }).toContain(work.caption);
      await expect.poll(async () => (await readLog(workLog)).map(row => row.action), { timeout: 30_000 })
        .toEqual(['notion-read', 'todoist-command', 'notion-append', 'github-comment']);
      const [, task, note, comment] = await readLog(workLog);
      assert.equal(task.type, 'item_add');
      assert.equal(task.args.project_id, 'project-fixture');
      assert.ok(task.args.description.includes(work.issueUrl));
      assert.match(note.insert_content.content, /todoist.com\/app\/task\/parser-task/);
      assert.equal(comment.body.split('\n\n')[0], work.finalAnswer);
      assert.equal((await arrange('occurrences', { followupId: watch.id })).occurrences.length, 1);
    } catch (error) {
      const thread = await nativePost('/api/threads/snapshot', entry).catch(() => null);
      console.error(JSON.stringify({ workModelCalls, lastWorkTool, log: await readLog(workLog), thread,
        occurrence: await occurrence(arrange, watch) }).slice(0, 13_000));
      throw error;
    }
    console.log('Verified a GitHub watch reading Notion and Feishu Docs, opening a Todoist task, appending to Notion, and returning the result to GitHub.');

  }

  if (runPersonal) {
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Telegram', exact: true }).click();
    const botName = page.getByText('@varin_fixture_bot', { exact: true });
    await expect(async () => {
      if (await botName.isVisible()) return;
      const token = page.getByLabel('Bot token', { exact: true });
      await token.fill('74001:fixture-token');
      await token.press('Enter');
      await expect(botName).toBeVisible({ timeout: 2500 });
    }).toPass({ timeout: 12_000 });
    await expect(async () => {
      const chat = page.getByLabel('Telegram chat ID', { exact: true });
      await chat.fill('-99001');
      await chat.press('Enter');
      await expect(page.getByText('Fixture forum (-99001)')).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 10_000 });

    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'WeChat', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'Back to Settings' })).toBeVisible();
    await expect(page.getByText('Pair your account to receive messages.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show pairing code' }).click();
    const qr = page.getByRole('img', { name: 'WeChat pairing QR code' });
    await expect(qr).toBeVisible();
    await expect.poll(() => qr.evaluate(img => img.naturalWidth > 0 && img.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
    const pin = page.getByLabel('Code shown in WeChat', { exact: true });
    await expect(pin).toBeFocused();
    await pin.fill('135790');
    await page.getByRole('button', { name: 'Verify', exact: true }).click();
    await expect(page.getByText('Paired', { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();

    for (const channel of personalChannels) {
      const { entry, connection, arrange, put } = await createWatch(`astrmira.${channel.slug}`, 'messages', {
        name: `Fixture ${channel.slug}`, filter: channel.filter, repeat: 'each',
        instruction: `${channel.caption}. Return the result and the attached file to the originating conversation.`,
      });
      channel.connectionId = connection.connectionId;
      channel.threadId = entry.threadId;
      channel.branchId = entry.branchId;
      const watch = await put();
      await expect.poll(async () => JSON.stringify(await occurrence(arrange, watch)), { timeout: 18_000 }).toContain(`fixture-${channel.slug}.csv`);
      if (channel.slug === 'telegram') {
        await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Telegram', exact: true }).click();
        const token = page.getByLabel('Bot token', { exact: true });
        await token.fill('74001:fixture-token');
        await token.press('Enter');
        await expect(token).toHaveValue('');
        const current = (await arrange('event-sources')).find(item => item.extensionId === 'astrmira.telegram' && item.sourceId === 'messages');
        assert.equal(current.connections.find(item => item.connectionId === connection.connectionId)?.accountId, connection.accountId);
      }
      const details = JSON.stringify(await occurrence(arrange, watch));
      assert.doesNotMatch(details, /wechat-secret-context|stranger-message|wechat-fixture-token/);
      const sent = async () => (await readLog(messagingLog)).filter(item => item.provider === channel.slug);
      try {
        await expect.poll(sent, { timeout: 35_000 }).toEqual(expect.arrayContaining(channel.slug === 'telegram' ? [
          expect.objectContaining({ method: 'acknowledge', offset: 772 }),
          expect.objectContaining({ method: 'sendMessage', target: '-99001', topic: 15, replyTo: 115, text: 'Here is your telegram result.' }),
          expect.objectContaining({ method: 'sendDocument', target: '-99001', topic: 15, replyTo: 115, filename: 'fixture-telegram.csv', contents: 'source,amount\ntelegram,19\n' }),
        ] : [
          expect.objectContaining({ method: 'acknowledge-replay' }),
          expect.objectContaining({ method: 'upload', contents: 'source,amount\nwechat,23\n' }),
          expect.objectContaining({ method: 'sendmessage', target: 'fixture@im.wechat', items: [{ text: 'Here is your wechat result.' }] }),
          expect.objectContaining({ method: 'sendmessage', target: 'fixture@im.wechat', items: [{ filename: 'fixture-wechat.csv', parameter: 'wechat-upload-receipt' }] }),
        ]));
        assert.equal((await arrange('occurrences', { followupId: watch.id })).occurrences.length, 1);
      } catch (error) {
        console.error(JSON.stringify({ channel, occurrence: JSON.parse(details) }).slice(0, 10000));
        throw error;
      }
    }
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Telegram', exact: true }).click();
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.getByRole('button', { name: 'Remove connection', exact: true }).click();
    await expect(botName).toHaveCount(0);
    await expect(page.getByText('Connect a bot to get started.')).toBeVisible();
    console.log('Verified Telegram reconnect and removal, WeChat pairing, original inputs and same-chat delivery.');
  }
  if (enterprise) {
    for (const channel of enterpriseChannels) {
      await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: channel.name, exact: true }).click();
      const label = `Fixture ${channel.name}`;
      await expect(async () => {
        if (await page.getByText(label, { exact: true }).isVisible()) return;
        await page.getByLabel('Connection name', { exact: true }).fill(label);
        await page.getByLabel(channel.app, { exact: true }).fill(`fixture-${channel.slug}`);
        const secret = page.getByLabel(channel.key, { exact: true });
        await secret.fill('fixture-enterprise-secret');
        await secret.press('Enter');
        await expect(page.getByText(label, { exact: true })).toBeVisible({ timeout: 3500 });
      }).toPass({ timeout: 15_000 });
      if (channel.slug === 'qqbot') {
        const mode = page.getByLabel('Conversation type');
        await expect(mode).toHaveValue('chat');
        await expect(mode.locator('option[value="guild"]')).toHaveText('Public guild channels');
      }
    }
    for (const channel of enterpriseChannels) {
      const { entry, connection, arrange, put } = await createWatch(`astrmira.${channel.slug}`, 'messages', {
        name: `Watch ${channel.name}`, filter: channel.filter, repeat: 'each',
        instruction: `${channel.caption}. Return the result and original file to the originating conversation.`,
      });
      channel.connectionId = connection.connectionId;
      channel.threadId = entry.threadId;
      channel.branchId = entry.branchId;
      enterprise.arm(channel.slug);
      const watch = await put();
      const details = async () => JSON.stringify(await occurrence(arrange, watch));
      try {
        await expect.poll(details, { timeout: 20_000 }).toContain(`fixture-${channel.slug}.csv`);
        assert.doesNotMatch(await details(), /fixture-enterprise-secret|ding-original|ding-media-token|dingtalk-ticket/);
        const contents = enterpriseBytes(channel.slug).toString('utf8');
        const text = `Here is your ${channel.slug} result.`;
        const entry = partial => expect.objectContaining(partial);
        const expected = channel.slug === 'wecom' ? [
          entry({ method: 'upload', contents }), entry({ method: 'send', chatId: 'wecom-group', text }),
          entry({ method: 'send', chatId: 'wecom-group', mediaId: 'wecom-file' }),
        ] : channel.slug === 'dingtalk' ? [
          entry({ method: 'ack', delivery: 'ding-first' }), entry({ method: 'ack', delivery: 'ding-duplicate' }),
          entry({ method: 'upload', contents }), entry({ method: 'send', chatId: 'ding-group', type: 'sampleText', message: { content: text } }),
          entry({ method: 'send', chatId: 'ding-group', type: 'sampleFile',
            message: { mediaId: '@ding-media', fileName: 'fixture-dingtalk.csv', fileType: 'csv' } }),
        ] : [
          entry({ method: 'upload', contents }),
          entry({ method: 'send', message: text }), entry({ method: 'send', mediaId: 'qq-file' }),
        ];
        const events = async () => (await readLog(messagingLog)).filter(item => item.provider === channel.slug);
        await expect.poll(events, { timeout: 45_000 }).toEqual(expect.arrayContaining(expected));
        assert.equal((await arrange('occurrences', { followupId: watch.id })).occurrences.length, 1);
        if (channel.slug === 'qqbot') {
          assert.equal(new Set((await events()).filter(item => item.method === 'send').map(item => item.seq)).size, 2);
          enterprise.reconnectQQ();
          await expect.poll(events, { timeout: 18_000 }).toEqual(expect.arrayContaining([entry({ method: 'resume', sequence: 3 })]));
        }
      } catch (error) {
        console.error(JSON.stringify({ channel, occurrence: await details() }).slice(0, 10_000));
        throw error;
      }
    }
    console.log('Installed WeCom, DingTalk and QQ Bot. Verified original bytes, same-chat delivery, duplicate events and QQ session recovery through the actual Host.');
  }
  if (overseas) {
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    for (const channel of overseas.channels) {
      await nav.getByRole('button', { name: channel.name, exact: true }).click();
      const label = 'Fixture ' + channel.name;
      const connected = page.getByText(label, { exact: true });
      // A Host catalog refresh can remount a managed settings page after another connection changes.
      await expect(async () => {
        if (await connected.isVisible()) return;
        await page.getByLabel('Connection name', { exact: true }).fill(label);
        for (const [field, value] of Object.entries(channel.fields)) await page.getByLabel(field, { exact: true }).fill(value);
        await page.getByRole('button', { name: 'Connect', exact: true }).click();
        await expect(connected).toBeVisible({ timeout: 2500 });
      }).toPass({ timeout: 15_000 });
      const accepted = page.getByText('The platform accepted this connection.', { exact: true });
      await expect(async () => {
        if (await accepted.isVisible()) return;
        await page.getByRole('button', { name: 'Check connection', exact: true }).click();
        await expect(accepted).toBeVisible({ timeout: 1500 });
      }).toPass({ timeout: 12_000 });
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const portField = page.getByLabel('Local webhook port', { exact: true });
    await expect(portField).toBeVisible();
    assert.ok(await portField.evaluate(control => {
      const { left, right } = control.getBoundingClientRect();
      return left >= 0 && right <= window.innerWidth;
    }));
    await page.setViewportSize({ width: 1280, height: 900 });

    const completed = await Promise.allSettled(overseas.channels.map(async channel => {
      const { slug } = channel;
      const { entry, connection, arrange, put } = await createWatch('astrmira.' + slug, 'messages', {
        name: 'Watch ' + channel.name, filter: channel.filter, repeat: 'each',
        instruction: channel.caption + '. Return the result and original file to the originating conversation.',
      });
      channel.connectionId = connection.connectionId;
      channel.threadId = entry.threadId;
      channel.branchId = entry.branchId;
      const watch = await put();
      if (slug === 'teams' || slug === 'whatsapp') {
        const endpoint = overseas.url(slug);
        if (slug === 'whatsapp') {
          const query = new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': 'fixture-meta-verify', 'hub.challenge': '4231' });
          await expect.poll(() => fetch(endpoint + '?' + query).then(response => response.text(), () => ''), { timeout: 15_000 }).toBe('4231');
          query.set('hub.verify_token', 'wrong');
          assert.equal((await fetch(endpoint + '?' + query)).status, 403);
        } else {
          await expect.poll(() => fetch(endpoint).then(response => response.status, () => 0), { timeout: 15_000 }).toBe(405);
        }
        const { body, headers, forged } = overseas.signed(slug);
        const submit = auth => fetch(endpoint, { method: 'POST', body: JSON.stringify(body), headers: auth });
        assert.equal((await submit(forged)).status, 401);
        assert.equal((await submit(headers)).status, 200);
        assert.equal((await submit(headers)).status, 200);
      }
      const details = async () => JSON.stringify(await occurrence(arrange, watch));
      const events = async () => (await readLog(messagingLog)).filter(row => row.provider === slug);
      try {
        await expect.poll(details, { timeout: 35_000 }).toContain(overseasFile(slug));
        const { text, ...target } = channel.expected;
        const item = expect.objectContaining;
        await expect.poll(events, { timeout: 45_000 }).toEqual(expect.arrayContaining([
          item({ method: 'send', text, ...target }), item({ method: 'upload', contents: overseasBytes(slug) }), item({ method: 'share', ...target }),
        ]));
        if (slug === 'slack') await expect.poll(events).toEqual(expect.arrayContaining([
          item({ method: 'ack', id: 'slack-first' }), item({ method: 'ack', id: 'slack-duplicate' }),
        ]));
        if (slug === 'discord') {
          overseas.disconnectDiscord();
          await expect.poll(events, { timeout: 18_000 }).toEqual(expect.arrayContaining([item({ method: 'resume', sequence: 2 })]));
        }
        assert.equal((await arrange('occurrences', { followupId: watch.id })).occurrences.length, 1);
        console.log('Verified ' + channel.name + ' in an installed Varin Host.');
      } catch (error) {
        console.error(JSON.stringify({ channel: slug, occurrence: await details(), events: await events() }).slice(0, 10_000));
        throw error;
      }
    }));
    const failures = completed.filter(item => item.status === 'rejected');
    for (const failure of failures) console.error(failure.reason);
    assert.equal(failures.length, 0);
  }
  if (office) {
    const nav = page.getByRole('navigation', { name: 'Settings sections' });
    const field = name => page.getByLabel(name, { exact: true });
    async function configureOffice(title, connection, values) {
      await nav.getByRole('button', { name: title, exact: true }).click();
      const visible = page.getByText(connection, { exact: true });
      await expect(async () => {
        if (await visible.isVisible()) return;
        for (const [key, value] of Object.entries({ 'Connection name': connection, ...values })) {
          if (key === 'SMTP encryption') await page.getByRole('combobox', { name: key, exact: true }).selectOption(value, { timeout: 2500 });
          else await field(key).fill(value, { timeout: 2500 });
        }
        await page.getByRole('button', { name: 'Connect', exact: true }).click({ timeout: 2500 });
        await expect(visible).toBeVisible({ timeout: 3500 });
      }).toPass({ timeout: 18_000 });
    }
    const { imap, smtp, from } = office.config;
    await configureOffice('Email (IMAP/SMTP)', 'Fixture mailbox', {
      'Email address': from, 'IMAP hostname': imap.host, 'IMAP port (optional)': String(imap.port),
      'Password or app password': imap.password, 'SMTP hostname': smtp.host, 'SMTP port (optional)': String(smtp.port), 'SMTP encryption': 'tls',
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(field('IMAP hostname')).toBeVisible();
    assert.ok(await field('IMAP hostname').evaluate(input => input.getBoundingClientRect().right <= innerWidth));
    await page.setViewportSize({ width: 1280, height: 900 });
    await configureOffice('Calendar (CalDAV)', 'Fixture CalDAV account', { 'CalDAV server URL': 'https://caldav.fixture.invalid/',
      Username: 'calendar-owner', 'Password or app password': 'fixture-calendar-password', 'Calendar for Bot watches (optional)': 'Work' });

    await nav.getByRole('button', { name: 'Microsoft 365', exact: true }).click();
    await field('Connection name').fill('Fixture Outlook');
    await field('Application ID').fill('077c29ed-3026-4ee0-a8a5-312e9f78bc2d');
    await page.getByRole('button', { name: 'Add connection', exact: true }).click();
    await finishAuthorization('Open Microsoft sign-in', 'ms-fixture-code');

    await nav.getByRole('button', { name: 'Google Workspace', exact: true }).click();
    await page.getByRole('combobox', { name: 'Connection type', exact: true }).selectOption('calendar');
    await field('Connection name').fill('Fixture Google Calendar');
    await field('Desktop OAuth client JSON').fill(JSON.stringify({ installed: { client_id: 'fixture.apps.googleusercontent.com' } }));
    await page.getByRole('button', { name: 'Connect a calendar', exact: true }).click();
    await finishAuthorization('Open Google sign-in', 'fixture-code');

    await Promise.all(officeChannels.map(async channel => {
      const { entry, connection, arrange, put } = await createWatch('astrmira.' + channel.slug, 'messages', {
        name: 'Watch ' + channel.slug, filter: channel.filter, repeat: 'each',
        instruction: channel.caption + '. Return the result and original file to the originating email.',
      });
      Object.assign(channel, entry, { connectionId: connection.connectionId });
      const watch = await put();
      if (channel.slug === 'mail') {
        await expect.poll(() => office.idle, { timeout: 18_000 }).toBe(true);
        office.push('browser-original');
      }
      await expect.poll(async () => JSON.stringify(await occurrence(arrange, watch)), { timeout: 25_000 }).toContain(overseasFile(channel.slug));
      if (channel.slug === 'mail') {
        await expect.poll(() => office.observed.smtp.length, { timeout: 40_000 }).toBe(1);
        const [sent] = office.observed.smtp;
        assert.deepEqual(sent.recipient, ['replies@example.test']);
        assert.equal(sent.mail.inReplyTo, '<browser-original@example.test>');
        assert.equal(sent.mail.text.trim(), 'Here is your mail result.');
        assert.equal(sent.mail.attachments[0].filename, 'fixture-mail.csv');
        assert.equal(sent.mail.attachments[0].content.toString(), imapOriginal);
      } else {
        await expect.poll(() => readLog(messagingLog), { timeout: 40_000 }).toEqual(expect.arrayContaining([
          expect.objectContaining({ provider: 'outlook', action: 'reply-draft', comment: 'Here is your microsoft-365 result.' }),
          expect.objectContaining({ provider: 'outlook', action: 'attach', name: 'fixture-microsoft-365.csv', contents: 'source,total\noutlook,42\n' }),
          expect.objectContaining({ provider: 'outlook', action: 'submit' }),
        ]));
      }
    }));
    for (const [plugin, source, caption] of [
      ['caldav', 'calendar-events', 'Fixture CalDAV calendar change'],
      ['microsoft-365', 'calendar-events', 'Fixture Outlook calendar change'],
      ['google-workspace', 'google-calendar', 'Fixture Google calendar change'],
    ]) {
      const { arrange, put } = await createWatch('astrmira.' + plugin, source, { name: caption, filter: { change: 'upsert' }, instruction: 'Summarize this calendar change.' });
      const watch = await put();
      await expect.poll(async () => JSON.stringify(await occurrence(arrange, watch)), { timeout: 30_000 }).toContain(caption);
    }
    await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await page.getByRole('button', { name: 'Remove connection', exact: true }).click();
    await expect(page.getByText('Fixture Google Calendar', { exact: true })).toHaveCount(0);
    console.log('Verified IMAP/SMTP over TLS, Outlook attachments and calendar watches with default dates, and Google OAuth connection removal.');
  }
  if (runLegacy) {
    await configuration(page, 'astrmira.feishu');
    await page.getByLabel('Connection name', { exact: true }).fill('Fixture Feishu');
    await page.getByLabel('App ID', { exact: true }).fill('fixture-app');
    await page.getByLabel('App Secret', { exact: true }).fill('fixture-secret');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('Fixture Feishu', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show conversations', exact: true }).click();
    await expect(page.getByLabel('Sample team chat ID')).toHaveValue('oc_fixture');

    await configuration(page, 'astrmira.google-workspace');
    await page.getByLabel('Connection name').fill('Fixture Gmail');
    await page.getByLabel('Desktop OAuth client JSON').fill(JSON.stringify({ installed: { client_id: 'fixture.apps.googleusercontent.com' } }));
    await page.getByLabel('Gmail label for original attachments (optional)').fill('Varin originals');
    await page.getByRole('button', { name: 'Connect a mailbox' }).click();
    const link = page.getByRole('link', { name: 'Open Google sign-in' });
    await expect(link).toBeVisible();
    const authorize = new URL(await link.getAttribute('href'));
    const callback = new URL(authorize.searchParams.get('redirect_uri'));
    callback.searchParams.set('state', authorize.searchParams.get('state'));
    callback.searchParams.set('code', 'fixture-code');
    await page.getByLabel('Callback address').fill(callback.href);
    await page.getByRole('button', { name: 'Finish authorization' }).click();
    await page.getByRole('button', { name: 'Check mailbox' }).click();
    await expect(page.getByText('Reading fixture@example.test', { exact: true })).toBeVisible();

    const gmail = await createWatch('astrmira.google-workspace', 'gmail-inbox', {
      name: 'Fixture inbox', filter: { sender: 'customer@example.test' }, instruction: 'Read the new Gmail message.',
    });
    const watch = await gmail.put();

    await page.getByRole('tablist', { name: 'Main navigation' }).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(editor).toBeVisible({ timeout: 15_000 });
    const send = async text => { await editor.fill(text); await page.getByRole('button', { name: 'Send message', exact: true }).click(); };
    await send(prompt);
    await page.getByRole('button', { name: 'Save rule', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Delivery rule saved', exact: true })).toBeVisible();
    await expect(page.getByText('Fixture rule saved.', { exact: true })).toBeVisible({ timeout: 30_000 });
    const deliveries = () => readLog(feishuLog);
    assert.equal((await deliveries()).length, 0);
    await send(later);
    await expect(page.getByText('This is the final fixture delivery.', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(deliveries, { timeout: 25_000 }).toMatchObject([{ receive_id: 'oc_fixture', msg_type: 'text', content: '{"text":"This is the final fixture delivery."}' }]);
    await expect.poll(async () => JSON.stringify(await occurrence(gmail.arrange, watch)), { timeout: 80_000, intervals: [500, 2_000, 5_000] }).toContain('requested-original.csv');
    await page.keyboard.press('ControlOrMeta+Comma');
    await configuration(page, 'astrmira.feishu');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByLabel('App ID', { exact: true })).toBeVisible();
    assert.ok(await page.getByLabel('App ID', { exact: true }).evaluate(field => {
      const rect = field.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= window.innerWidth;
    }), 'The settings form fits a phone-width browser.');
    console.log('Installed both official archives, delivered a later task through Feishu and committed a Gmail event to a native Bot watch.');
  }
} catch (error) {
  console.error(log.join(''));
  if (page) console.error((await page.locator('body').ariaSnapshot().catch(() => '')).slice(0, 8_000));
  throw error;
} finally {
  await browser?.close();
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = once(host, 'exit', { signal: AbortSignal.timeout(15_000) });
    if (host.connected) host.disconnect();
    await exited.catch(() => stopChildTree(host));
  }
  await enterprise?.close();
  await overseas?.close();
  await office?.close();
  await provider?.close();
  await rm(harness, { recursive: true, force: true, maxRetries: 3 });
}
