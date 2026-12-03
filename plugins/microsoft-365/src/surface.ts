import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinCredentialAuthorizationState, VarinExtensionStaticContribution } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.microsoft-365.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, 'Microsoft 365',
      text('Connect Outlook email, calendars or a OneDrive project folder with your Microsoft account.', '用 Microsoft 账号连接 Outlook 邮箱、日历或 OneDrive 项目目录。'));
    const form = element('form', undefined, 'vi-form vi-card'), list = element('section', undefined, 'vi-list'), authorization = element('section', undefined, 'vi-card');
    authorization.hidden = true;
    const name = element('input'), id = element('input'), tenant = element('input'), product = element('select'), start = element('input'), end = element('input'),
      driveFolder = element('input');
    name.required = id.required = true;
    start.type = end.type = 'date';
    for (const [value, title] of [['both', text('Mail and calendar', '邮件和日历')], ['mail', text('Mail only', '仅邮件')],
      ['calendar', text('Calendar only', '仅日历')], ['drive', text('OneDrive folder only', '仅 OneDrive 目录')]]) {
      const option = element('option', title); option.value = value!; product.append(option);
    }
    const range = element('section', undefined, 'vi-form');
    range.append(element('h3', text('Calendar watch range (optional)', '日历关注范围（可选）')),
      element('p', text('Leave dates blank to follow your primary calendar in a moving window, from about 30 days back to 90 days ahead. Enter both dates for a fixed period.',
        '留空时关注主日历，范围随时间滚动，约为过去 30 天到未来 90 天。也可以填写起止日期来关注固定时段。'), 'vi-muted'),
      label(text('Watch start date', '关注开始日期'), start), label(text('Watch end date', '关注结束日期'), end));
    product.onchange = () => {
      range.style.display = ['mail', 'drive'].includes(product.value) ? 'none' : '';
      driveFolder.required = product.value === 'drive';
    };
    driveFolder.placeholder = 'Projects/Varin';
    const submit = button(text('Add connection', '添加连接'), undefined, true); submit.type = 'submit';
    form.append(external(text('Microsoft Entra app setup', 'Microsoft Entra 应用配置'),
      'https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app'),
      label(text('Connection name', '连接名称'), name), label(text('Application ID', '应用 ID'), id),
      label(text('Tenant ID or domain (optional)', '租户 ID 或域名（可选）'), tenant), label(text('Connect', '连接内容'), product), range,
      label(text('OneDrive folder path', 'OneDrive 文件夹路径'), driveFolder), submit);
    root.append(form, authorization, list);
    async function waitFor(initial: VarinCredentialAuthorizationState, payload: { connectionId: string; authorizationId: string },
      waiting: (state: VarinCredentialAuthorizationState) => boolean) {
      let current = initial;
      while (current.status === 'pending' && waiting(current) && !mount.signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 500));
        if (mount.signal.aborted) break;
        current = await host('authorization', payload);
      }
      return current;
    }
    async function authorize(connectionId: string) {
      const initial = await host<VarinCredentialAuthorizationState>('authorize', connectionId);
      const body = { connectionId, authorizationId: initial.id };
      const state = await waitFor(initial, body, value => !value.authorizationUrl);
      if (mount.signal.aborted) return;
      if (!state.authorizationUrl) throw new Error(state.message ?? text('Microsoft sign-in could not start.', '无法启动 Microsoft 登录。'));
      const url = new URL(state.authorizationUrl);
      if (url.origin !== 'https://login.microsoftonline.com') throw new Error('Unexpected Microsoft authorization URL.');
      const input = element('input'); input.type = 'url';
      const finish = button(text('Finish authorization', '完成授权'), () => trigger(mount.signal, status, finish, async () => {
        const submitted = await host<VarinCredentialAuthorizationState>('complete', { ...body, redirect: input.value.trim() });
        input.value = '';
        const result = await waitFor(submitted, body, () => true);
        if (mount.signal.aborted) return;
        if (result.status !== 'completed') throw new Error(result.message ?? text('Microsoft authorization is incomplete.', 'Microsoft 授权未完成。'));
        authorization.hidden = true;
        authorization.replaceChildren();
        await refresh();
        announce(status, text('Microsoft account connected.', 'Microsoft 账号已连接。'));
      }), true);
      const cancel = button(text('Cancel', '取消'), () => trigger(mount.signal, status, cancel, async () => {
        await host('cancel', body); authorization.hidden = true; authorization.replaceChildren();
      }));
      authorization.replaceChildren(element('h3', text('Authorize Microsoft 365', '授权 Microsoft 365')),
        external(text('Open Microsoft sign-in', '打开 Microsoft 登录'), url.href),
        element('p', text('After sign-in, paste the complete localhost callback URL, even if the page does not load.',
          '登录后请粘贴完整的 localhost 回调地址，即使回调页打不开也可以复制地址。'), 'vi-muted'),
        label(text('Callback address', '回调地址'), input), finish, cancel);
      authorization.hidden = false;
    }
    async function refresh() {
      const rows = await host<ConnectionView[]>('status');
      if (mount.signal.aborted) return;
      list.replaceChildren();
      for (const entry of rows) {
        const row = element('article', undefined, 'vi-card'), actions = element('div', undefined, 'vi-row');
        row.append(element('strong', entry.displayName), element('p',
          text(entry.connected ? 'Connected' : 'Authorization needed', entry.connected ? '已连接' : '待授权'), 'vi-muted'), actions);
        if (entry.connected) {
          const test = button(text('Check connection', '检查连接'), () => trigger(mount.signal, status, test, async () => {
            await host('test', entry.connectionId); announce(status, text('Microsoft Graph accepted this connection.', 'Microsoft Graph 已接受此连接。'));
          }));
          const disconnect = button(text('Disconnect', '断开连接'), () => trigger(mount.signal, status, disconnect, async () => {
            await host('disconnect', entry.connectionId); await refresh();
          }));
          actions.append(test, disconnect);
        } else {
          const retry = button(text('Authorize', '授权'), () => trigger(mount.signal, status, retry, () => authorize(entry.connectionId)));
          actions.append(retry);
        }
        if (!entry.connected) actions.append(removeConnectionButton(mount.signal, status, () => host('remove', entry.connectionId), refresh));
        list.append(row);
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      trigger(mount.signal, status, submit, async () => {
        await host('connect', { displayName: name.value, clientId: id.value, tenant: tenant.value,
          product: product.value, start: start.value, end: end.value, driveFolder: driveFolder.value });
        await refresh();
        announce(status, text('Choose Authorize to sign in to the new connection.', '选择「授权」登录新连接。'));
      });
    };
    void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
  }));
});
