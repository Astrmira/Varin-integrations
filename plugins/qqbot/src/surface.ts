import { enterpriseSettings } from '../../../shared/enterprise-surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default enterpriseSettings(manifest.id, manifest.contributions, {
  title: ['QQ Bot', 'QQ 机器人'], appLabel: 'App ID', secretLabel: 'App Secret', conversationModes: true,
  guide: 'https://github.com/tencent-connect/qqbot-nodejs/blob/main/USAGE.md',
  description: ['Connect a bot from the QQ Open Platform. Use the approved conversation type, then select QQ Bot messages in Schedules & Watches.',
    '连接 QQ 开放平台机器人，选择已开通的会话类型，然后在 Bot 的「日程与关注」选择 QQ 机器人消息。'],
});
