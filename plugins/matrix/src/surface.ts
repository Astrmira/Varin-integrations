import manifest from '../varin.extension.json' with { type: 'json' };
import { connectionSettings } from '../../../shared/connection-settings.js';

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ["Matrix","Matrix"],
  guide: 'https://spec.matrix.org/latest/client-server-api/',
  description: [
    "Connect a Matrix account joined to the unencrypted rooms you want to watch.",
    "连接已加入目标房间的 Matrix 账号，支持未加密房间。",
  ],
  fields: [
    { key: 'url', label: ["Homeserver URL","主服务器网址"], type: 'url' },
    { key: 'token', label: ["Access token","访问令牌"], type: 'password' },
  ],
});
