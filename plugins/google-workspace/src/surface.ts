import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinCredentialAuthorizationState, VarinExtensionStaticContribution, JsonValue } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import { mcpPreset, products, type Product } from './preset.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.google-workspace.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, 'Google Workspace', text(
      'Set up Google’s official tools, connect a Drive folder, or add Gmail and Calendar watches.',
      '设置 Google 官方工具、连接 Drive 资料目录，或添加 Gmail 和日历关注。'));
    const presets = element('section', undefined, 'vi-card');
    if (mount.props.openMcpCatalog) {
      presets.append(element('h3', text('Workspace tools', 'Workspace 工具')),
        element('p', text('Connect Google’s official tools for mail, tasks, calendars and project files.',
          '连接用于邮件、任务、日历和项目资料的 Google 官方工具。'), 'vi-muted'),
        button(text('Open official MCP integrations', '打开官方 MCP 集成'), () => mount.props.openMcpCatalog?.('google-workspace'), true));
    } else {
      renderLegacyPresets(presets, mount.signal, status);
    }

    function renderLegacyPresets(presets: HTMLElement, signal: AbortSignal, status: HTMLElement) {
      presets.append(element('h3', text('Workspace tools', 'Workspace 工具')),
        element('p', text('Select the products you use. Add the generated configuration in Settings → MCP and sign in there. Each entry keeps its own selected account.',
          '选择使用的产品，把生成的配置加入「设置 → MCP」，再在 MCP 中登录。每个连接保留自己选定的账号。'), 'vi-muted'),
        external(text('Set up a Google OAuth client for the official MCP servers', '配置 Google 官方 MCP 的 OAuth 客户端'),
          'https://developers.google.com/workspace/guides/configure-mcp-servers#quick_setup_for_personal_use'));

      const choice = new Map<Product, { enabled: HTMLInputElement; write: HTMLInputElement }>();
      for (const [key, product] of Object.entries(products) as Array<[Product, typeof products[Product]]>) {
        const line = element('div', undefined, 'vi-row');
        const enabled = element('input'), write = element('input');
        enabled.type = write.type = 'checkbox';
        enabled.checked = key === 'gmail';
        write.disabled = !enabled.checked;
        enabled.addEventListener('change', () => { write.disabled = !enabled.checked; });
        const toggle = element('label', undefined, 'vi-row');
        toggle.append(enabled, element('span', product.title));
        line.append(toggle);
        if (product.write.length) {
          const action = element('label', undefined, 'vi-row');
          action.append(write, element('span', key === 'gmail' ? text('Draft and send', '允许草稿和发送') : text('Allow writes', '允许写入')));
          line.append(action);
        }
        choice.set(key, { enabled, write });
        presets.append(line);
      }
      const clientId = element('input'), clientSecret = element('input'), suffix = element('input');
      clientSecret.type = 'password';
      clientSecret.autocomplete = 'new-password';
      const clientFields = element('div', undefined, 'vi-form');
      clientFields.append(label('OAuth Client ID', clientId), label('OAuth Client Secret', clientSecret),
        label(text('Connection name suffix (optional)', '连接名称后缀（可选）'), suffix));
      presets.append(clientFields);
      const preview = element('textarea');
      preview.readOnly = true;
      preview.spellcheck = false;
      preview.setAttribute('aria-label', text('MCP configuration', 'MCP 配置'));
      preview.hidden = true;
      const copy = button(text('Copy MCP configuration', '复制 MCP 配置'), () => trigger(signal, status, copy, async () => {
        const selected = [...choice].flatMap(([product, item]) => item.enabled.checked ? [{ product, write: item.write.checked }] : []);
        if (!selected.length) throw new Error(text('Choose at least one product.', '至少选择一个产品。'));
        const id = clientId.value.trim();
        if (!id) throw new Error(text('Enter the Google OAuth Client ID.', '填写 Google OAuth Client ID。'));
        const configuration = JSON.stringify(mcpPreset({ id, secret: clientSecret.value.trim() }, selected, suffix.value), null, 2);
        try {
          await navigator.clipboard.writeText(configuration);
          preview.hidden = true;
          preview.value = '';
          announce(status, text('Copied. Paste into the MCP configuration editor and merge with your existing servers.', '已复制。可粘贴到 MCP 配置编辑器并合并到已有配置。'));
        } catch {
          preview.value = configuration;
          preview.hidden = false;
          preview.focus();
          preview.select();
        }
      }), true);
      presets.append(copy, preview);
    }

    const watches = element('section', undefined, 'vi-card');
    watches.append(element('h3', text('Mail and calendar watches', '邮件和日历关注')),
      element('p', text('Use a Desktop OAuth client JSON and enable the API of the source you pick. Drive files stay within the configured folder.',
        '使用桌面 OAuth 客户端 JSON，并启用所选来源的 API。Drive 工具会在所选目录中读取资料。'), 'vi-muted'));
    const name = element('input'), json = element('textarea'), originalsLabel = element('input'), calendarId = element('input'), driveFolder = element('input');
    const kind = element('select');
    for (const [value, title] of [['gmail', text('Gmail inbox', 'Gmail 收件箱')], ['calendar', text('Google Calendar', 'Google 日历')],
      ['drive', text('Google Drive folder', 'Google Drive 目录')]]) {
      const option = element('option', title); option.value = value!; kind.append(option);
    }
    json.spellcheck = false;
    const rows = element('div', undefined, 'vi-list');
    const authView = element('div', undefined, 'vi-card');
    authView.hidden = true;
    const mailOptions = element('div', undefined, 'vi-form'), calendarOptions = label(text('Calendar ID (defaults to primary)', '日历 ID（默认主日历）'), calendarId);
    const driveOptions = label(text('Drive folder link or ID', 'Drive 目录链接或 ID'), driveFolder);
    mailOptions.append(label(text('Gmail label for original attachments (optional)', '导入原件的 Gmail 标签（可选）'), originalsLabel),
      element('p', text('Use an existing Gmail label. New inbox mail with that label includes original files; other mail contributes sender and subject only.',
        '填写已有的 Gmail 标签名称。带该标签的新邮件会附上原件，其余邮件只接纳发件人和主题。'), 'vi-muted'));
    watches.append(label(text('Watch source', '关注来源'), kind), label(text('Watch connection name', '关注连接名称'), name),
      label(text('Desktop OAuth client JSON', '桌面 OAuth 客户端 JSON'), json), mailOptions, calendarOptions, driveOptions);

    async function authScreen(connectionId: string, initial: VarinCredentialAuthorizationState) {
      if (mount.signal.aborted) return;
      authView.hidden = false;
      authView.replaceChildren(element('h3', text('Authorize the Google watch', '授权 Google 关注')));
      const input = element('input'); input.type = 'url'; input.spellcheck = false;
      const url = external(text('Open Google sign-in', '打开 Google 登录'), '#');
      url.hidden = true;
      const payload = { connectionId, authorizationId: initial.id };
      const showStatus = (state: VarinCredentialAuthorizationState) => {
        if (mount.signal.aborted || !authView.contains(url)) return;
        if (state.authorizationUrl && new URL(state.authorizationUrl).origin === 'https://accounts.google.com') {
          url.href = state.authorizationUrl; url.hidden = false;
        }
        if (state.status === 'completed') {
          input.value = '';
          authView.hidden = true;
          authView.replaceChildren();
          announce(status, text('Google watch connected.', 'Google 关注已连接。'));
          void refresh().catch(error => announce(status, String(error), true));
        } else if (state.status === 'failed') {
          announce(status, state.message ?? text('Google authorization failed.', 'Google 授权失败。'), true);
        }
      };
      const submit = button(text('Finish authorization', '完成授权'), () => trigger(mount.signal, status, submit, async () => {
        showStatus(await host('complete', { ...payload, redirect: input.value.trim() }));
        input.value = '';
      }), true);
      const cancel = button(text('Cancel', '取消'), () => trigger(mount.signal, status, cancel, async () => {
        await host('cancel', payload);
        authView.hidden = true;
        authView.replaceChildren();
      }));
      const actions = element('div', undefined, 'vi-row'); actions.append(submit, cancel);
      authView.append(url, element('p', text('After sign-in, copy the full callback address into this field, even if the loopback page could not load.',
        '登录后，把回调页的完整地址粘贴到这里。如果本机页面打不开，仍可复制地址栏。'), 'vi-muted'),
      label(text('Callback address', '回调地址'), input), actions);
      showStatus(initial);
      let current = initial;
      try {
        while (current.status === 'pending' && !mount.signal.aborted && authView.contains(url)) {
          await new Promise(resolve => setTimeout(resolve, 500));
          if (mount.signal.aborted || !authView.contains(url)) return;
          current = await host('authorization', payload);
          showStatus(current);
        }
      } catch (error) {
        if (!mount.signal.aborted && authView.contains(url)) announce(status, String(error), true);
      }
    }

    async function authorize(id: string) {
      const state = await host<VarinCredentialAuthorizationState>('authorize', id);
      void authScreen(id, state).catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
    }

    async function refresh() {
      const values = await host<ConnectionView[]>('status');
      if (mount.signal.aborted) return;
      rows.replaceChildren();
      for (const item of values) {
        const line = element('div', undefined, 'vi-row');
        line.append(element('strong', item.displayName), element('span', item.connected ? text('Connected', '已连接') : text('Authorization needed', '待授权'), 'vi-muted'));
        if (item.connected) {
          const test = button(item.connectionId.startsWith('calendar:') ? text('Check calendar', '检查日历') :
            item.connectionId.startsWith('drive:') ? text('Check folder', '检查目录') : text('Check mailbox', '检查邮箱'),
            () => trigger(mount.signal, status, test, async () => {
            const value = await host<{ email?: string; calendar?: string; folder?: string }>('test', item.connectionId);
            const name = value.folder ?? value.calendar ?? value.email ?? item.displayName;
            announce(status, text('Reading ' + name, '可读取 ' + name));
          }));
          const disconnect = button(text('Disconnect', '断开'), () => trigger(mount.signal, status, disconnect, async () => {
            await host('disconnect', item.connectionId); await refresh();
          }));
          line.append(test, disconnect);
        } else {
          const connect = button(text('Authorize', '授权'), () => trigger(mount.signal, status, connect, () => authorize(item.connectionId)));
          line.append(connect);
        }
        rows.append(line);
      }
    }

    const begin = button(text('Connect a mailbox', '连接邮箱'), () => trigger(mount.signal, status, begin, async () => {
      let client: JsonValue;
      try { client = JSON.parse(json.value) as JsonValue; }
      catch { throw new Error(text('Paste the complete Desktop OAuth client JSON downloaded from Google Cloud.', '请粘贴从 Google Cloud 下载的完整桌面 OAuth 客户端 JSON。')); }
      const created = await host<{ connectionId: string }>('connect', { client, displayName: name.value, kind: kind.value,
        originalsLabel: originalsLabel.value, calendar: calendarId.value, driveFolder: driveFolder.value });
      json.value = name.value = originalsLabel.value = calendarId.value = driveFolder.value = '';
      await refresh();
      await authorize(created.connectionId);
    }), true);
    kind.onchange = () => {
      mailOptions.style.display = kind.value === 'gmail' ? '' : 'none';
      calendarOptions.style.display = kind.value === 'calendar' ? '' : 'none';
      driveOptions.style.display = kind.value === 'drive' ? '' : 'none';
      begin.textContent = kind.value === 'drive' ? text('Connect a Drive folder', '连接 Drive 目录') :
        kind.value === 'calendar' ? text('Connect a calendar', '连接日历') : text('Connect a mailbox', '连接邮箱');
    };
    kind.dispatchEvent(new Event('change'));
    watches.append(begin, rows, authView);
    root.append(presets, watches);
    void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
    return () => root.remove();
  }));
});
