import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['QQ Bot', 'QQ 机器人'], appLabel: 'App ID', secretLabel: 'App Secret',
  choice: { key: 'channelMode', label: ['Conversation type', '会话类型'],
    values: { chat: ['Private chats and groups', '私聊和群聊'], guild: ['Public guild channels', '公开频道'] } },
  guide: 'https://github.com/tencent-connect/qqbot-nodejs/blob/main/USAGE.md',
  description: ['Connect a bot from the QQ Open Platform. Use the approved conversation type, then select QQ Bot messages in Schedules & Watches.',
    '连接 QQ 开放平台机器人，选择已开通的会话类型，然后在 Bot 的「日程与关注」选择 QQ 机器人消息。'],
});
