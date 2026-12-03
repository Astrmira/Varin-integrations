import manifest from '../varin.extension.json' with { type: 'json' };
import { connectionSettings } from '../../../shared/connection-settings.js';

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ["iMessage","iMessage"],
  guide: 'https://github.com/BlueBubblesApp/bluebubbles-docs/blob/master/server/developer-guides/rest-api-and-webhooks.md',
  description: [
    "Connect a BlueBubbles server running on a Mac signed in to Messages.",
    "连接运行在 Mac 上的 BlueBubbles 服务，Mac 需已登录「信息」。",
  ],
  fields: [
    { key: 'url', label: ["BlueBubbles URL","BlueBubbles 网址"], type: 'url' },
    { key: 'password', label: ["BlueBubbles password","BlueBubbles 密码"], type: 'password' },
  ],
});
