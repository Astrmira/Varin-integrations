import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.mail.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, text('Email (IMAP/SMTP)', '邮箱（IMAP/SMTP）'),
      text('Connect an existing mailbox. Choose a folder for new-message watches.', '连接已有邮箱，并选择 Bot 要关注的邮件文件夹。'));
    const setup = element('section', undefined, 'vi-card'), form = element('form', undefined, 'vi-form');
    const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
    function field(key: string, title: string, type = 'text', required = false) {
      const input = element('input');
      input.type = type;
      input.required = required;
      input.spellcheck = false;
      if (type === 'password') input.autocomplete = 'new-password';
      if (type === 'number') { input.min = '1'; input.max = '65535'; }
      inputs.set(key, input);
      return label(title, input);
    }
    function tls(prefix: string, defaultMode: string) {
      const select = element('select');
      for (const [value, name] of [['tls', 'TLS'], ['starttls', 'STARTTLS']]) {
        const option = element('option', name); option.value = value!; select.append(option);
      }
      select.value = defaultMode;
      inputs.set(prefix + 'Tls', select);
      return label(prefix.toUpperCase() + text(' encryption', ' 加密方式'), select);
    }
    const preset = element('select');
    for (const [value, name] of [['custom', text('Custom server', '自定义服务器')], ['icloud', 'iCloud Mail']]) {
      const option = element('option', name); option.value = value!; preset.append(option);
    }
    const apple = external(text('iCloud server and app password setup', 'iCloud 服务器与 App 专用密码设置'), 'https://support.apple.com/en-us/102525');
    apple.hidden = true;
    preset.onchange = () => {
      const values = preset.value === 'icloud' ? { imapHost: 'imap.mail.me.com', imapPort: '993', imapTls: 'tls',
        smtpHost: 'smtp.mail.me.com', smtpPort: '587', smtpTls: 'starttls' } : { imapHost: '', imapPort: '', imapTls: 'tls',
        smtpHost: '', smtpPort: '', smtpTls: 'starttls' };
      for (const [key, value] of Object.entries(values)) inputs.get(key)!.value = value;
      apple.hidden = preset.value !== 'icloud';
    };
    const submit = button(text('Connect', '连接'), undefined, true); submit.type = 'submit';
    form.append(label(text('Provider preset', '邮箱预设'), preset), apple,
      field('displayName', text('Connection name', '连接名称'), 'text', true),
      field('from', text('Email address', '邮箱地址'), 'email', true),
      element('h3', text('Incoming mail', '收信')),
      field('imapHost', text('IMAP hostname', 'IMAP 主机名'), 'text', true),
      tls('imap', 'tls'), field('imapPort', text('IMAP port (optional)', 'IMAP 端口（可选）'), 'number'),
      field('imapUser', text('IMAP username (optional)', 'IMAP 用户名（可选）')),
      field('imapPassword', text('Password or app password', '密码或 App 专用密码'), 'password', true),
      field('folder', text('Watched folder (defaults to INBOX)', '关注文件夹（默认 INBOX）')),
      element('h3', text('Outgoing mail (optional)', '发信（可选）')),
      field('smtpHost', text('SMTP hostname', 'SMTP 主机名')), tls('smtp', 'starttls'),
      field('smtpPort', text('SMTP port (optional)', 'SMTP 端口（可选）'), 'number'),
      field('smtpUser', text('SMTP username (optional)', 'SMTP 用户名（可选）')),
      field('smtpPassword', text('SMTP password (optional)', 'SMTP 密码（可选）'), 'password'),
      element('p', text('SMTP uses the IMAP username and password when these are blank. Use the full email address where your provider requires it.',
        'SMTP 用户名和密码留空时沿用 IMAP 设置。邮箱服务要求完整地址作为用户名时，请填完整地址。'), 'vi-muted'), submit);
    setup.append(form);
    const rows = element('section', undefined, 'vi-list');
    root.append(setup, rows);
    async function refresh() {
      const list = await host<ConnectionView[]>('status');
      if (mount.signal.aborted) return;
      rows.replaceChildren();
      for (const connection of list) {
        const row = element('article', undefined, 'vi-card');
        row.append(element('strong', connection.displayName),
          element('p', text(connection.connected ? 'Connected' : 'Disconnected', connection.connected ? '已连接' : '已断开'), 'vi-muted'));
        if (connection.connected) {
          const test = button(text('Check connection', '检查连接'), () => trigger(mount.signal, status, test, async () => {
            await host('test', connection.connectionId);
            announce(status, text('The mail servers accepted the connection.', '邮箱服务器已接受连接。'));
          }));
          const disconnect = button(text('Disconnect', '断开连接'), () => trigger(mount.signal, status, disconnect, async () => {
            await host('disconnect', connection.connectionId); await refresh();
          }));
          const actions = element('div', undefined, 'vi-row'); actions.append(test, disconnect); row.append(actions);
        }
        if (!connection.connected) row.append(removeConnectionButton(mount.signal, status, () => host('remove', connection.connectionId), refresh));
        rows.append(row);
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      trigger(mount.signal, status, submit, async () => {
        await host('connect', Object.fromEntries([...inputs].map(([key, field]) => [key, field.value])));
        for (const field of inputs.values()) if (field instanceof HTMLInputElement && field.type === 'password') field.value = '';
        await refresh();
        announce(status, text('Connected. Select Incoming email in Bot → Schedules & Watches.', '已连接。在 Bot → 日程与关注选择「Incoming email」。'));
      });
    };
    void refresh().catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
  }));
});
