import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, text, trigger, type ConnectionView } from './surface.js';
import './settings.css';

type Localized = [english: string, chinese: string];
export type SettingFields = {
  key: string; label: string | Localized; type?: 'text' | 'url' | 'password' | 'number'; optional?: boolean;
}[];
type Options = {
  title: Localized;
  description: Localized;
  appLabel?: string;
  secretLabel?: string;
  fields?: SettingFields;
  guide: string;
  conversationModes?: boolean;
  connectedMessage?: Localized;
  mcpPreset?: { catalogId: string; config: object; title: Localized; instructions: Localized };
};

export function enterpriseSettings(id: string, contributions: unknown[], options: Options) {
  return defineSurfaceExtension(context => {
    const host = hostClient(context, `${id}.connection`);
    context.contribute(contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
      const { root, status } = panel(container, text(...options.title), text(...options.description));
      const setup = element('section', undefined, 'vi-card'), form = element('form', undefined, 'vi-form');
      const name = element('input');
      name.required = true;
      const configuration: SettingFields = options.fields ?? [
        { key: 'appId', label: options.appLabel ?? 'App ID' }, { key: 'secret', label: options.secretLabel ?? 'Secret', type: 'password' },
      ];
      const inputs = configuration.map(field => {
        const control = element('input');
        control.type = field.type ?? 'text';
        control.required = !field.optional;
        control.spellcheck = false;
        if (control.type === 'password') control.autocomplete = 'new-password';
        return { control, field };
      });
      const connect = button(text('Connect', '连接'), undefined, true);
      connect.type = 'submit';
      form.append(label(text('Connection name', '连接名称'), name));
      for (const { control, field } of inputs) form.append(label(typeof field.label === 'string' ? field.label : text(...field.label), control));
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
      setup.append(element('h3', text('Add a connection', '添加连接')),
        external(text('Platform setup guide', '平台配置指南'), options.guide), form);
      const list = element('section', undefined, 'vi-list');
      root.append(setup, list);
      if (options.mcpPreset && mount.props.openMcpCatalog) {
        const target = options.mcpPreset.catalogId;
        const section = element('section', undefined, 'vi-card');
        section.append(element('p', text('Search code and read repository discussions with the official MCP integration.',
          '可通过官方 MCP 搜索代码并阅读仓库讨论。'), 'vi-muted'),
        button(text('Open official MCP integration', '打开官方 MCP 集成'), () => mount.props.openMcpCatalog?.(target), true));
        root.append(section);
      } else if (options.mcpPreset) {
        const preset = options.mcpPreset;
        const section = element('section', undefined, 'vi-card');
        const preview = element('textarea');
        preview.readOnly = true;
        preview.hidden = true;
        preview.setAttribute('aria-label', text(...preset.title));
        const copy = button(text(...preset.title), () => trigger(mount.signal, status, copy, async () => {
          const config = JSON.stringify(preset.config, null, 2);
          try {
            await navigator.clipboard.writeText(config);
            announce(status, text('Copied. Paste into Varin’s MCP configuration.', '已复制。把配置粘贴到 Varin 的 MCP 设置。'));
          } catch {
            preview.value = config;
            preview.hidden = false;
            preview.focus();
            preview.select();
          }
        }));
        section.append(element('p', text(...preset.instructions), 'vi-muted'), copy, preview);
        root.append(section);
      }

      async function refresh() {
        const rows = await host<ConnectionView[]>('status');
        if (mount.signal.aborted) return;
        list.replaceChildren(element('h3', text('Connections on this Host', '当前 Host 的连接')));
        if (!rows.length) list.append(element('p', text('No connections yet.', '暂无连接。'), 'vi-muted'));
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
          await host('connect', { displayName: name.value.trim(), ...Object.fromEntries(inputs.map(({ control, field }) => [field.key, control.value.trim()])),
            ...(mode?.value === 'guild' && { channelMode: 'guild' }) });
          for (const { control } of inputs) if (control.type === 'password') control.value = '';
          await refresh();
          announce(status, text(...(options.connectedMessage ?? ['Connected. Add a watch in Bot → Schedules & Watches to receive messages.',
            '已连接。到 Bot 的「日程与关注」添加关注，即可接收消息。'])));
        });
      };
      void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
    }));
  });
}
