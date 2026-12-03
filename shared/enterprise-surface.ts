import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, text, trigger, type ConnectionView } from './surface.js';
import './settings.css';

type Localized = [english: string, chinese: string];
type Options = {
  title: Localized;
  description: Localized;
  appLabel: string;
  secretLabel: string;
  guide: string;
  conversationModes?: boolean;
};

export function enterpriseSettings(id: string, contributions: unknown[], options: Options) {
  return defineSurfaceExtension(context => {
    const host = hostClient(context, `${id}.connection`);
    context.contribute(contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
      const { root, status } = panel(container, text(...options.title), text(...options.description));
      const setup = element('section', undefined, 'vi-card'), form = element('form', undefined, 'vi-form');
      const name = element('input'), appId = element('input'), secret = element('input');
      name.required = appId.required = secret.required = true;
      appId.spellcheck = secret.spellcheck = false;
      secret.type = 'password';
      secret.autocomplete = 'new-password';
      const connect = button(text('Connect', '连接'), undefined, true);
      connect.type = 'submit';
      form.append(label(text('Connection name', '连接名称'), name), label(options.appLabel, appId), label(options.secretLabel, secret));
      const mode = options.conversationModes ? element('select') : undefined;
      if (mode) {
        for (const [value, title] of [['chat', text('Private chats and groups', '私聊和群聊')], ['guild', text('Public guild channels', '公开频道')]]) {
          const option = element('option', title);
          option.value = value!;
          mode.append(option);
        }
        form.append(label(text('Conversation type', '会话类型'), mode));
      }
      form.append(connect);
      setup.append(element('h3', text('Connect a bot', '连接机器人')),
        external(text('Platform setup guide', '平台配置指南'), options.guide), form);
      const list = element('section', undefined, 'vi-list');
      root.append(setup, list);

      async function refresh() {
        const rows = await host<ConnectionView[]>('status');
        if (mount.signal.aborted) return;
        list.replaceChildren(element('h3', text('Connections on this Host', '当前 Host 的连接')));
        if (!rows.length) list.append(element('p', text('Connect a bot to get started.', '连接机器人后即可开始。'), 'vi-muted'));
        for (const row of rows) {
          const card = element('article', undefined, 'vi-card');
          card.append(element('strong', row.displayName), element('p',
            row.connected ? text('Credential configured', '凭据已配置') : text('Disconnected', '已断开'), 'vi-muted'));
          if (row.connected) {
            const actions = element('div', undefined, 'vi-row');
            const check = button(text('Check connection', '检查连接'), () => trigger(mount.signal, status, check, async () => {
              await host('test', row.connectionId);
              announce(status, text('The platform accepted this connection.', '平台已接受此连接。'));
            }));
            const disconnect = button(text('Disconnect', '断开连接'), () => trigger(mount.signal, status, disconnect, async () => {
              await host('disconnect', row.connectionId);
              await refresh();
            }));
            actions.append(check, disconnect);
            card.append(actions);
          }
          list.append(card);
        }
      }
      form.onsubmit = event => {
        event.preventDefault();
        trigger(mount.signal, status, connect, async () => {
          await host('connect', { displayName: name.value.trim(), appId: appId.value.trim(), secret: secret.value.trim(),
            ...(mode?.value === 'guild' && { channelMode: 'guild' }) });
          secret.value = '';
          await refresh();
          announce(status, text('Bot connected. Add a watch in Bot → Schedules & Watches to receive messages.',
            '机器人已连接。到 Bot 的「日程与关注」添加关注，即可接收消息。'));
        });
      };
      void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
    }));
  });
}
