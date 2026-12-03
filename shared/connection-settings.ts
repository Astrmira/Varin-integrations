import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution, VarinSettingsPageMountPropsV1 } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from './surface.js';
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
  choice?: { key: string; label: Localized; values: Record<string, Localized> };
  connectedMessage?: Localized;
  extra?: (props: VarinSettingsPageMountPropsV1) => HTMLElement | undefined;
};

export function connectionSettings(id: string, contributions: unknown[], options: Options) {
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
      const choice = options.choice ? element('select') : undefined;
      if (choice && options.choice) {
        for (const [value, title] of Object.entries(options.choice.values)) {
          const option = element('option', text(...title));
          option.value = value;
          choice.append(option);
        }
        form.append(label(text(...options.choice.label), choice));
      }
      form.append(connect);
      setup.append(element('h3', text('Add a connection', '添加连接')),
        external(text('Platform setup guide', '平台配置指南'), options.guide), form);
      const list = element('section', undefined, 'vi-list');
      root.append(setup, list);
      const extra = options.extra?.(mount.props);
      if (extra) root.append(extra);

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
          if (!row.connected) card.append(removeConnectionButton(mount.signal, status, () => host('remove', row.connectionId), refresh));
          list.append(card);
        }
      }
      form.onsubmit = event => {
        event.preventDefault();
        trigger(mount.signal, status, connect, async () => {
          await host('connect', { displayName: name.value.trim(), ...Object.fromEntries(inputs.map(({ control, field }) => [field.key, control.value.trim()])),
            ...(choice && options.choice && { [options.choice.key]: choice.value }) });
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
