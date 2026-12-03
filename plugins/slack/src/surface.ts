import manifest from '../varin.extension.json' with { type: 'json' };
import { connectionSettings } from '../../../shared/connection-settings.js';

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ["Slack","Slack"],
  guide: 'https://docs.slack.dev/apis/events-api/using-socket-mode/',
  description: [
    "Connect a workspace app with Socket Mode enabled.",
    "连接已开启 Socket Mode 的 Slack 工作区应用。",
  ],
  fields: [
    { key: 'botToken', label: ["Bot token","机器人令牌"], type: 'password' },
    { key: 'appToken', label: ["App-level token","应用级令牌"], type: 'password' },
  ],
});
