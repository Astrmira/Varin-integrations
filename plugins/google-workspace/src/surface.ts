import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinCredentialAuthorizationState, VarinExtensionStaticContribution, JsonValue } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.google-workspace.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, 'Google Workspace', text(
      'Set up Google’s official tools, connect a Drive folder, or add Gmail and Calendar watches.',
      '设置 Google 官方工具、连接 Drive 资料目录，或添加 Gmail 和日历关注。'));
    const presets = element('section', undefined, 'vi-card');
    const openMcpCatalog = mount.props.openMcpCatalog;
    if (openMcpCatalog) presets.append(element('h3', text('Workspace tools', 'Workspace 工具')),
      element('p', text('Connect Google’s official tools for mail, tasks, calendars and project files.',
        '连接用于邮件、任务、日历和项目资料的 Google 官方工具。'), 'vi-muted'),
      button(text('Open official MCP integrations', '打开官方 MCP 集成'), () => openMcpCatalog('google-workspace'), true));

    const watches = element('section', undefined, 'vi-card');
    watches.append(element('h3', text('Google connections', 'Google 连接')),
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
    watches.append(label(text('Connection type', '连接类型'), kind), label(text('Connection name', '连接名称'), name),
      label(text('Desktop OAuth client JSON', '桌面 OAuth 客户端 JSON'), json), mailOptions, calendarOptions, driveOptions);

    async function authScreen(connectionId: string, initial: VarinCredentialAuthorizationState) {
      if (mount.signal.aborted) return;
      authView.hidden = false;
      authView.replaceChildren(element('h3', text('Authorize Google access', '授权 Google 访问')));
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
          announce(status, text('Google connection ready.', 'Google 连接已就绪。'));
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
      const values = await host<Array<ConnectionView & { kind: 'calendar' | 'drive' | 'gmail' }>>('status');
      if (mount.signal.aborted) return;
      rows.replaceChildren();
      for (const item of values) {
        const line = element('div', undefined, 'vi-row');
        line.append(element('strong', item.displayName), element('span', item.connected ? text('Connected', '已连接') : text('Authorization needed', '待授权'), 'vi-muted'));
        if (item.connected) {
          const test = button(item.kind === 'calendar' ? text('Check calendar', '检查日历') :
            item.kind === 'drive' ? text('Check folder', '检查目录') : text('Check mailbox', '检查邮箱'),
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
        if (!item.connected) line.append(removeConnectionButton(mount.signal, status, () => host('remove', item.connectionId), refresh));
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
    if (openMcpCatalog) root.append(presets);
    root.append(watches);
    void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
    return () => root.remove();
  }));
});
