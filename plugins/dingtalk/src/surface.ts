import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['DingTalk', '钉钉'], appLabel: 'Client ID', secretLabel: 'Client Secret',
  guide: 'https://github.com/open-dingtalk/dingtalk-stream-sdk-nodejs',
  description: ['Connect an enterprise bot with Stream mode enabled. Select DingTalk messages in your Bot’s Schedules & Watches.',
    '连接已开启 Stream 模式的企业应用机器人，再到 Bot 的「日程与关注」选择钉钉消息。'],
});
