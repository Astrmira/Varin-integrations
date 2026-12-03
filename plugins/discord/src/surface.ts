import manifest from '../varin.extension.json' with { type: 'json' };
import { enterpriseSettings } from '../../../shared/enterprise-surface.js';

export default enterpriseSettings(manifest.id, manifest.contributions, {
  title: ["Discord","Discord"],
  guide: 'https://docs.discord.com/developers/events/gateway',
  description: [
    "Connect an installed bot with the Message Content intent enabled.",
    "连接已安装且开启 Message Content 权限的 Discord 机器人。",
  ],
  fields: [
    { key: 'token', label: ["Bot token","机器人令牌"], type: 'password' },
  ],
});
