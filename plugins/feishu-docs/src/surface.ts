import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['Feishu & Lark Docs', '飞书 / Lark 文档'],
  description: ['Use a custom app with read access to the Drive folder. Enter feishu for Feishu or lark for Lark.',
    '使用有云空间目录读取权限的自建应用。飞书填写 feishu，Lark 填写 lark。'],
  fields: [
    { key: 'platform', label: ['Platform (feishu or lark)', '平台（feishu 或 lark）'] },
    { key: 'appId', label: 'App ID' },
    { key: 'appSecret', label: 'App Secret', type: 'password' },
    { key: 'folder', label: ['Drive folder link or token', '云空间目录链接或令牌'] },
  ],
  guide: 'https://open.larksuite.com/document/server-docs/docs/docx-v1/docx-overview',
  connectedMessage: ['Connected. Ask a Bot to list the connected Drive folder.', '已连接。在对话里让 Bot 查看该云空间目录。'],
});
