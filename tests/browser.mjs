import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const varin = path.resolve(process.env.VARIN_SOURCE ?? path.join(root, '..', 'Varin'));
const requireVarin = createRequire(path.join(varin, 'package.json'));
const { chromium, expect } = requireVarin('@playwright/test');
const { startProvider } = await import(pathToFileURL(path.join(varin, 'tests/browser/provider.mjs')).href);
const { stopChildTree } = await import(pathToFileURL(path.join(varin, 'scripts/dev-startup.mjs')).href);
const harness = await mkdtemp(path.join(tmpdir(), 'varin-integrations-e2e-'));
const data = path.join(harness, 'data'), workspace = path.join(harness, 'workspace');
const feishuLog = path.join(harness, 'feishu.jsonl');
const password = 'local-integrations-fixture';
const kernelName = process.platform === 'win32' ? 'varin-kernel.exe' : 'varin-kernel';
const debug = path.join(varin, 'kernel', 'target', 'debug', kernelName);
const release = path.join(varin, 'artifacts', 'build', `kernel-${process.platform}-${process.arch}`, kernelName);
const kernel = process.env.VARIN_KERNEL_PATH ?? await access(debug).then(() => debug, () => release);
const log = [];
let provider, host, browser, page;

try {
  await Promise.all([mkdir(data), mkdir(workspace)]);
  provider = await startProvider();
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
  const settings = {
    'models.json': { channels: [{ id: 'fixture', name: 'Local fixture', enabled: true, type: 'openai-compatible', baseUrl: `${provider.url}/v1`,
      authentication: { kind: 'none' }, parameters: {}, models: [{ id: 'fixture-chat', name: 'Fixture Chat', enabled: true, operations: ['chat'] }] }] },
    'agent-settings.json': { defaultProvider: 'fixture', defaultModel: 'fixture-chat' },
    'settings.json': { autoUpdateChecksEnabled: false, shortcutOverrides: { open_settings: 'mod+comma' },
      projects: [{ id: 'fixture-workspace', label: 'Fixture workspace', path: workspace }] },
  };
  await Promise.all(Object.entries(settings).map(([name, value]) => writeFile(path.join(data, name), JSON.stringify(value))));
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VARIN_|NODE_OPTIONS$|(?:GH|GITHUB)(?:_ENTERPRISE)?_TOKEN$)/i.test(name)));
  const preload = path.join(import.meta.dirname, 'provider-fixture.cjs').replaceAll('\\', '/');
  host = fork(path.join(varin, 'tests/browser/host-child.mjs'), [path.join(varin, 'packages/web/server/index.js')], {
    cwd: workspace, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], detached: process.platform !== 'win32', windowsHide: true,
    env: { ...environment, NODE_OPTIONS: `--require "${preload}"`, GH_CONFIG_DIR: path.join(harness, 'github'),
      INTEGRATIONS_TEST_FEISHU_LOG: feishuLog, VARIN_DATA_DIR: data, VARIN_WORKSPACE_ROOT: workspace, VARIN_WORKSPACE_LOCKDOWN: 'true', VARIN_UI_PASSWORD: password,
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

  for (const slug of ['feishu', 'google-workspace']) {
    const manifest = JSON.parse(await readFile(path.join(root, 'plugins', slug, 'varin.extension.json'), 'utf8'));
    const publish = path.join(root, 'artifacts', slug, manifest.version);
    const archive = `${manifest.id}-${manifest.version}-any-any.tgz`;
    const preview = await API('releases/preview-archive', await readFile(path.join(publish, archive)), 'POST', {
      'Content-Type': 'application/octet-stream', 'X-Varin-Archive-Name': encodeURIComponent(archive),
    });
    const { snapshot } = await API('catalog', undefined, 'GET');
    const installed = await API('releases/install', { previewId: preview.previewId, expectedHostId: snapshot.hostId, expectedRevision: snapshot.revision });
    const reviewed = await API('review-capabilities', { extensionId: manifest.id, expectedRevision: installed.revision,
      decisions: manifest.capabilities.host.map(capability => ({ capability, realm: 'host', granted: true })) });
    await API(`extensions/${manifest.id}/enabled`, { expectedRevision: reviewed.snapshot.revision, enabled: true }, 'PATCH');
  }
  await page.reload();
  await expect(editor).toBeVisible();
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
  await configuration(page, 'astrmira.feishu');
  await page.getByLabel('Connection name', { exact: true }).fill('Fixture Feishu');
  await page.getByLabel('App ID', { exact: true }).fill('fixture-app');
  await page.getByLabel('App Secret', { exact: true }).fill('fixture-secret');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Fixture Feishu', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show conversations', exact: true }).click();
  await expect(page.getByLabel('Sample team chat ID')).toHaveValue('oc_fixture');

  await configuration(page, 'astrmira.google-workspace');
  await page.getByLabel('OAuth Client ID', { exact: true }).fill('fixture.apps.googleusercontent.com');
  await page.getByRole('button', { name: 'Copy MCP configuration' }).click();
  const clipboard = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  assert.equal(clipboard.mcpServers['google-gmail'].url, 'https://gmailmcp.googleapis.com/mcp/v1');
  await page.getByLabel('Watch connection name').fill('Fixture Gmail');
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

  async function nativePost(path, data) {
    const response = await page.request.post(url + path, { data, headers: { Origin: url } });
    const body = await response.json();
    assert.ok(response.ok(), `${path}: ${response.status()} ${JSON.stringify(body)}`);
    return body;
  }
  const { bot } = await nativePost('/api/harness/bots', { name: 'Integration fixture Bot' });
  const { entry } = await nativePost(`/api/harness/bots/${bot.id}/entry`, {});
  const arrange = (method, extra = {}) => nativePost(`/api/threads/followup/${method}`, { ...entry, ...extra });
  const sources = await arrange('event-sources');
  const mailbox = sources.find(item => item.extensionId === 'astrmira.google-workspace' && item.sourceId === 'gmail-inbox').connections.find(item => item.available);
  const watch = await arrange('arrangement/put', { arrangement: { key: 'fixture-gmail-watch', botId: bot.id,
    threadId: entry.threadId, branchId: entry.branchId, name: 'Fixture inbox', instruction: 'Read the new Gmail message.',
    source: { extensionId: 'astrmira.google-workspace', sourceId: 'gmail-inbox', connectionId: mailbox.connectionId, accountId: mailbox.accountId },
    filter: { sender: 'customer@example.test' }, timing: { kind: 'immediate' },
  } });

  await page.getByRole('tablist', { name: 'Main navigation' }).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(editor).toBeVisible({ timeout: 15_000 });
  const send = async text => { await editor.fill(text); await page.getByRole('button', { name: 'Send message', exact: true }).click(); };
  await send(prompt);
  await page.getByRole('button', { name: 'Save rule', exact: true }).click();
  await expect(page.getByText('Fixture rule saved.', { exact: true })).toBeVisible();
  const deliveries = () => readFile(feishuLog, 'utf8').then(raw => raw.trim().split('\n').map(JSON.parse), error => error.code === 'ENOENT' ? [] : Promise.reject(error));
  assert.equal((await deliveries()).length, 0);
  await send(later);
  await expect(page.getByText('This is the final fixture delivery.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(deliveries, { timeout: 25_000 }).toMatchObject([{ receive_id: 'oc_fixture', msg_type: 'text', content: '{"text":"This is the final fixture delivery."}' }]);
  await expect.poll(async () => {
    const items = await arrange('occurrences', { followupId: watch.id });
    const occurrence = items.occurrences[0];
    return occurrence ? JSON.stringify(await arrange('occurrence', { followupId: watch.id, occurrenceId: occurrence.id })) : '';
  }, { timeout: 80_000, intervals: [500, 2_000, 5_000] }).toContain('requested-original.csv');
  await page.keyboard.press('ControlOrMeta+Comma');
  await configuration(page, 'astrmira.feishu');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel('App ID', { exact: true })).toBeVisible();
  assert.ok(await page.getByLabel('App ID', { exact: true }).evaluate(field => {
    const rect = field.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= window.innerWidth;
  }), 'The settings form fits a phone-width browser.');
  console.log('Installed both official archives, delivered a later task through Feishu and committed a Gmail event to a native Bot watch.');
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
  await provider?.close();
  await rm(harness, { recursive: true, force: true, maxRetries: 3 });
}
