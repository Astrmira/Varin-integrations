import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.feishu.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, text('Feishu & Lark', '飞书与 Lark'), text(
      'Connect a bot on this Varin Host, then bind its conversations in your Bot’s Schedules & Watches.',
      '在当前 Varin Host 连接机器人，再到 Bot 的「日程与关注」绑定会话。'));
    const setup = element('section', undefined, 'vi-card');
    setup.append(element('h3', text('Connect a bot', '连接机器人')),
      external(text('Configure event subscriptions in Feishu', '在飞书配置事件订阅'), 'https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case'));
    const form = element('form', undefined, 'vi-form');
    const displayName = element('input'), appId = element('input'), appSecret = element('input');
    displayName.required = appId.required = appSecret.required = true;
    appId.spellcheck = appSecret.spellcheck = false;
    appSecret.type = 'password';
    appSecret.autocomplete = 'new-password';
    const platform = element('select');
    for (const [value, title] of [['feishu', '飞书 (Feishu)'], ['lark', 'Lark']] as const) {
      const option = element('option', title); option.value = value; platform.append(option);
    }
    const connect = button(text('Connect', '连接'), undefined, true);
    connect.type = 'submit';
    form.append(label(text('Connection name', '连接名称'), displayName), label(text('Platform', '平台'), platform),
      label('App ID', appId), label('App Secret', appSecret), connect);
    setup.append(form);
    const connections = element('section', undefined, 'vi-list');
    connections.setAttribute('aria-label', text('Bot connections', '机器人连接'));
    root.append(setup, connections);

    async function refresh() {
      const rows = await host<ConnectionView[]>('status');
      if (mount.signal.aborted) return;
      connections.replaceChildren(element('h3', text('Connections on this Host', '当前 Host 的连接')));
      if (!rows.length) connections.append(element('p', text('Connect a bot to get started.', '连接一个机器人后即可开始。'), 'vi-muted'));
      for (const connection of rows) {
        const row = element('article', undefined, 'vi-card');
        const heading = element('div', undefined, 'vi-row');
        heading.append(element('strong', connection.displayName), element('span', connection.connected ? text('Connected', '已连接') : text('Disconnected', '已断开'), 'vi-muted'));
        row.append(heading);
        if (!connection.connected) {
          row.append(removeConnectionButton(mount.signal, status, () => host('remove', connection.connectionId), refresh));
          connections.append(row);
          continue;
        }
        const actions = element('div', undefined, 'vi-row');
        const chats = element('div', undefined, 'vi-chats');
        const test = button(text('Test connection', '测试连接'), () => trigger(mount.signal, status, test, async () => {
          await host('test', connection.connectionId);
          announce(status, text('The bot can reach the Feishu API.', '机器人可访问飞书 API。'));
        }));
        let cursor: string | null | undefined;
        const list = button(text('Show conversations', '查看会话'), () => trigger(mount.signal, status, list, async () => {
          const next = await host<{ chats: Array<{ chatId: string; name: string }>; nextCursor: string | null }>('chats', {
            connectionId: connection.connectionId, ...(cursor ? { cursor } : {}),
          });
          if (mount.signal.aborted) return;
          if (!cursor) chats.replaceChildren();
          for (const chat of next.chats) {
            const entry = element('div', undefined, 'vi-row');
            const id = element('input'); id.value = chat.chatId; id.readOnly = true;
            id.setAttribute('aria-label', `${chat.name} ${text('chat ID', '会话 ID')}`);
            entry.append(element('span', chat.name), id);
            chats.append(entry);
          }
          if (!chats.childElementCount) chats.append(element('p', text('The bot is not in any listed conversations yet.', '当前没有可列出的会话。'), 'vi-muted'));
          cursor = next.nextCursor;
          list.textContent = cursor ? text('More conversations', '更多会话') : text('Refresh conversations', '刷新会话');
        }));
        const disconnect = button(text('Disconnect', '断开'), () => trigger(mount.signal, status, disconnect, async () => {
          await host('disconnect', connection.connectionId);
          await refresh();
        }));
        actions.append(test, list, disconnect);
        row.append(actions, chats);
        connections.append(row);
      }
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      trigger(mount.signal, status, connect, async () => {
        await host('connect', { appId: appId.value, appSecret: appSecret.value, platform: platform.value, displayName: displayName.value });
        appSecret.value = '';
        form.reset();
        await refresh();
        announce(status, text('Bot connected. Choose it from your Bot’s event sources.', '已连接。在 Bot 的事件来源里选择此连接即可绑定。'));
      });
    });
    void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
    return () => root.remove();
  }));
});
