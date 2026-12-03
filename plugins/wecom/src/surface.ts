import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['WeCom', '企业微信'], appLabel: 'Bot ID', secretLabel: 'Secret',
  guide: 'https://developer.work.weixin.qq.com/document/path/101463',
  description: ['Connect an intelligent bot to this Host, then select WeCom messages in your Bot’s Schedules & Watches. One Host should receive each robot’s messages.',
    '在当前 Host 连接智能机器人，然后在 Bot 的「日程与关注」选择企业微信消息。每个机器人由一台 Host 接收。'],
});
