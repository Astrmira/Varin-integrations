import { defineSettingsPageMount, defineSurfaceExtension } from '@varin/extension-sdk';
import type { VarinExtensionStaticContribution } from '@varin/extension-contract';
import { announce, button, element, external, hostClient, label, panel, removeConnectionButton, text, trigger, type ConnectionView } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import '../../../shared/settings.css';

type Pairing = { id: string; image: string; status: 'wait' | 'scanned' | 'pin' };
type Stage = Pairing['status'] | 'confirmed' | 'cancelled' | 'expired' | 'already_bound';

export default defineSurfaceExtension(context => {
  const host = hostClient(context, 'astrmira.wechat.connection');
  context.contribute(manifest.contributions[0] as VarinExtensionStaticContribution, defineSettingsPageMount((container, mount) => {
    const { root, status } = panel(container, text('WeChat', '微信'), text(
      'Pair your own WeChat account on this Host. Use the ClawBot private chat to send requests and files, and to receive results.',
      '在当前 Host 配对自己的微信账号。通过 ClawBot 私聊交办任务、发文件和接收结果。'));
    const setup = element('section', undefined, 'vi-card'), form = element('form', undefined, 'vi-form');
    const name = element('input');
    name.required = true;
    name.defaultValue = text('My WeChat', '我的微信');
    const begin = button(text('Show pairing code', '显示配对二维码'), undefined, true);
    begin.type = 'submit';
    form.append(label(text('Connection name', '连接名称'), name), begin);
    setup.append(element('h3', text('Pair WeChat', '配对微信')), form,
      external(text('WeChat pairing help', '微信配对说明'), 'https://github.com/Tencent/openclaw-weixin/blob/main/README.zh_CN.md'));
    const pairingPanel = element('section', undefined, 'vi-card'), list = element('section', undefined, 'vi-list');
    pairingPanel.hidden = true;
    root.append(setup, pairingPanel, list);
    let pairing: Pairing | null = null;

    async function refresh() {
      const rows = await host<ConnectionView[]>('status');
      if (mount.signal.aborted) return;
      list.replaceChildren(element('h3', text('Connections on this Host', '当前 Host 的连接')));
      if (!rows.length) list.append(element('p', text('Pair your account to receive messages.', '配对后即可接收消息。'), 'vi-muted'));
      for (const row of rows) {
        const card = element('article', undefined, 'vi-card');
        card.append(element('strong', row.displayName), element('p', row.connected ? text('Paired', '已配对') : text('Disconnected', '已断开'), 'vi-muted'));
        if (row.connected) {
          const disconnect = button(text('Disconnect', '断开连接'), () => trigger(mount.signal, status, disconnect, async () => {
            await host('disconnect', row.connectionId);
            await refresh();
          }));
          card.append(disconnect);
        }
        if (!row.connected) card.append(removeConnectionButton(mount.signal, status, () => host('remove', row.connectionId), refresh));
        list.append(card);
      }
    }

    function show(value: Pairing) {
      let polling = false;
      pairing = value;
      setup.hidden = true;
      pairingPanel.hidden = false;
      const instructions = element('p');
      instructions.setAttribute('role', 'status');
      const qr = element('img', undefined, 'vi-pairing-code');
      qr.src = value.image;
      qr.alt = text('WeChat pairing QR code', '微信配对二维码');
      qr.width = qr.height = 256;
      const save = element('a', text('Save QR image', '保存二维码图片'));
      save.href = value.image;
      save.download = 'wechat-pairing.png';
      const pinForm = element('form', undefined, 'vi-form'), pin = element('input');
      pin.inputMode = 'numeric';
      pin.autocomplete = 'one-time-code';
      pin.pattern = '[0-9]+';
      pin.required = true;
      const verify = button(text('Verify', '验证'), undefined, true);
      verify.type = 'submit';
      pinForm.append(label(text('Code shown in WeChat', '微信显示的验证码'), pin), verify);
      const cancel = button(text('Cancel pairing', '取消配对'), () => trigger(mount.signal, status, cancel, async () => {
        await host('cancel', value.id);
        close();
      }));
      const resume = button(text('Resume checking', '继续检查'), () => void check());
      resume.hidden = true;
      const statusLine = (stage: Stage) => {
        instructions.textContent = stage === 'pin' ? text('Enter the code shown on your phone.', '输入手机微信显示的验证码。')
          : stage === 'scanned' ? text('Confirm the pairing in WeChat.', '请在微信中确认配对。')
          : text('Scan this code in WeChat. On the same phone, save the image and scan it from your album.', '用微信扫一扫。如果在同一台手机上，保存图片后从相册识别。');
        const wasHidden = pinForm.hidden;
        pinForm.hidden = stage !== 'pin';
        if (!pinForm.hidden && wasHidden) pin.focus();
      };
      const close = () => {
        if (pairing?.id !== value.id) return;
        pairing = null;
        pairingPanel.hidden = true;
        pairingPanel.replaceChildren();
        setup.hidden = false;
        begin.focus();
      };
      async function check(code?: string) {
        if (polling || mount.signal.aborted || pairing?.id !== value.id) return;
        polling = true;
        resume.hidden = true;
        verify.disabled = true;
        try {
          do {
            const result = await host<{ status: Stage }>('poll', { id: value.id, ...(code ? { pin: code } : {}) });
            code = undefined;
            if (mount.signal.aborted || pairing?.id !== value.id) return;
            const stage = result.status;
            if (stage === 'confirmed') {
              close();
              await refresh();
              announce(status, text('WeChat paired. Add a WeChat watch, then send a message from the paired account.',
                '微信已配对。添加微信关注，然后从配对账号发一条消息。'));
              return;
            }
            if (stage === 'cancelled' || stage === 'expired' || stage === 'already_bound') {
              close();
              if (stage !== 'cancelled') announce(status, stage === 'already_bound'
                ? text('WeChat reports this bot is already bound. Check the ClawBot connection on your phone before pairing again.',
                  '微信显示机器人已绑定。请先在手机里检查 ClawBot 连接，再重新配对。')
                : text('The pairing code expired. Show a new code to try again.', '配对码已过期，请显示新的二维码重试。'), true);
              return;
            }
            statusLine(stage);
            if (stage === 'pin') { pin.value = ''; pin.focus(); return; }
            await new Promise(resolve => setTimeout(resolve, 750)); // Some provider transitions return before the long poll.
          } while (!mount.signal.aborted && pairing?.id === value.id);
        } catch (error) {
          if (!mount.signal.aborted && pairing?.id === value.id) { announce(status, String(error), true); resume.hidden = false; }
        } finally {
          polling = false;
          verify.disabled = false;
        }
      }
      pinForm.hidden = true;
      pinForm.onsubmit = event => { event.preventDefault(); void check(pin.value.trim()); };
      pairingPanel.replaceChildren(element('h3', text('Scan with WeChat', '用微信扫一扫')), instructions, qr, save, pinForm, resume, cancel);
      statusLine(value.status);
      if (value.status !== 'pin') void check();
    }

    form.onsubmit = event => {
      event.preventDefault();
      trigger(mount.signal, status, begin, async () => {
        const value = await host<Pairing>('begin', name.value.trim());
        if (!mount.signal.aborted) show(value);
      });
    };
    void Promise.all([refresh(), host<Pairing | null>('pairing')]).then(([, current]) => {
      if (current && !mount.signal.aborted && !pairing) show(current);
    }).catch(error => { if (!mount.signal.aborted) announce(status, String(error), true); });
  }));
});
