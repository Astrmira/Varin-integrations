import manifest from '../varin.extension.json' with { type: 'json' };
import { connectionSettings } from '../../../shared/connection-settings.js';

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ["Signal","Signal"],
  guide: 'https://github.com/bbernhard/signal-cli-rest-api',
  description: [
    "Link a Signal account in a local signal-cli REST bridge running in JSON-RPC mode.",
    "在本地以 JSON-RPC 模式运行 signal-cli REST 桥接，并关联 Signal 账号。",
  ],
  fields: [
    { key: 'url', label: ["Local bridge URL","本地桥接网址"], type: 'url' },
    { key: 'account', label: ["Linked account","已关联账号"] },
  ],
});
