import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['Notion', 'Notion'],
  description: ['Share a project page with your Notion integration. Varin can read the page and its descendants, and append results.',
    '把项目页面共享给你的 Notion 集成。Varin 可以读取这个页面及其子页面，也可以追加任务结果。'],
  fields: [
    { key: 'page', label: ['Root page link or ID', '根页面链接或 ID'] },
    { key: 'token', label: ['Notion integration token', 'Notion 集成令牌'], type: 'password' },
  ],
  guide: 'https://developers.notion.com/guides/get-started/create-a-notion-integration',
  connectedMessage: ['Connected. Ask a Bot to open the connected Notion page.', '已连接。在对话里让 Bot 打开已连接的 Notion 页面。'],
});
