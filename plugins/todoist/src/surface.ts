import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['Todoist', 'Todoist'],
  description: ['Connect a Todoist project to read tasks, update them and return results to the original task.',
    '连接一个 Todoist 项目，即可查看和更新任务，并把 Varin 的结果发回原任务。'],
  fields: [
    { key: 'projectId', label: ['Project ID', '项目 ID'] },
    { key: 'token', label: ['Personal API token', '个人 API 令牌'], type: 'password' },
  ],
  guide: 'https://developer.todoist.com/api/v1/#authentication',
  connectedMessage: ['Connected. Choose Todoist task changes in Bot → Schedules & Watches.', '已连接。在 Bot 的「日程与关注」选择 Todoist 任务变化。'],
});
