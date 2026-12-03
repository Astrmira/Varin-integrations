import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.telegram.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, 'Telegram', text(
      'Connect a bot on this Host. In your Varin Bot, choose Telegram messages under Schedules & Watches.',
      '在当前 Host 连接机器人，然后到 Varin Bot 的「日程与关注」选择 Telegram 消息。'));
    const setup = element('section', undefined, 'vi-card');
    const form = element('form', undefined, 'vi-form');
    const token = element('input');
    token.type = 'password';
    token.required = true;
    token.autocomplete = 'new-password';
    token.spellcheck = false;
    const connect = button(text('Connect', '连接'), undefined, true);
    connect.type = 'submit';
    form.append(label(text('Bot token', '机器人令牌'), token), connect);
    setup.append(element('h3', text('Connect a bot', '连接机器人')),
      external(text('Open BotFather', '打开 BotFather'), 'https://t.me/BotFather'), form);
    const list = element('section', undefined, 'vi-list');
    root.append(setup, list);

    async function refresh() {
      const rows = await host<ConnectionView[]>('status');
      if (mount.signal.aborted) return;
      list.replaceChildren(element('h3', text('Connections on this Host', '当前 Host 的连接')));
      if (!rows.length) list.append(element('p', text('Connect a bot to get started.', '连接机器人后即可开始。'), 'vi-muted'));
      for (const row of rows) {
        const card = element('article', undefined, 'vi-card');
        card.append(element('strong', row.displayName), element('p', row.connected ? text('Connected', '已连接') : text('Disconnected', '已断开'), 'vi-muted'));
        if (row.connected) {
          const actions = element('div', undefined, 'vi-row');
          const check = button(text('Check bot', '检查机器人'), () => trigger(mount.signal, status, check, async () => {
            await host('test', row.connectionId);
            announce(status, text('Bot is ready for a watch.', '机器人已就绪，可添加关注。'));
          }));
          const disconnect = button(text('Disconnect', '断开连接'), () => trigger(mount.signal, status, disconnect, async () => {
            await host('disconnect', row.connectionId);
            await refresh();
          }));
          actions.append(check, disconnect);
          const lookup = element('form', undefined, 'vi-form');
          const chatId = element('input');
          chatId.required = true;
          chatId.spellcheck = false;
          const found = element('output', '');
          found.setAttribute('role', 'status');
          const search = button(text('Check chat access', '检查会话访问'), undefined);
          search.type = 'submit';
          lookup.append(label(text('Telegram chat ID', 'Telegram 会话 ID'), chatId), search, found);
          lookup.onsubmit = event => {
            event.preventDefault();
            trigger(mount.signal, status, search, async () => {
              const chat = await host<{ chatId: string; name: string }>('chat', { connectionId: row.connectionId, chatId: chatId.value.trim() });
              found.value = `${chat.name} (${chat.chatId})`;
            });
          };
          card.append(actions, lookup);
        }
        if (!row.connected) card.append(removeConnectionButton(mount.signal, status, () => host('remove', row.connectionId), refresh));
        list.append(card);
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      trigger(mount.signal, status, connect, async () => {
        await host('connect', { token: token.value.trim() });
        token.value = '';
        await refresh();
        announce(status, text('Bot connected. Add a Telegram watch to receive messages.', '机器人已连接。添加 Telegram 关注即可接收消息。'));
      });
    };
    void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
  }));
});
