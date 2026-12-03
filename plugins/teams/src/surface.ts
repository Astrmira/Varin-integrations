import manifest from '../varin.extension.json' with { type: 'json' };
import { connectionSettings } from '../../../shared/connection-settings.js';

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ["Microsoft Teams","Microsoft Teams"],
  guide: 'https://learn.microsoft.com/en-us/microsoftteams/platform/agents-in-teams/connect-agent-without-sdk',
  description: [
    "Use a single-tenant Teams bot. Forward its HTTPS messaging endpoint to /webhook on the local port below.",
    "使用单租户 Teams 机器人，并将它的 HTTPS 消息入口转发到下方端口的 /webhook。",
  ],
  fields: [
    { key: 'appId', label: ["Application ID","应用 ID"] },
    { key: 'tenantId', label: ["Tenant ID","租户 ID"] },
    { key: 'secret', label: ["Client secret","客户端密钥"], type: 'password' },
    { key: 'port', label: ["Local webhook port","本地回调端口"], type: 'number' },
    { key: 'driveId', label: ["SharePoint drive ID","SharePoint 驱动器 ID"], type: 'text', optional: true },
    { key: 'folderId', label: ["SharePoint folder item ID","SharePoint 文件夹项目 ID"], type: 'text', optional: true },
  ],
});
