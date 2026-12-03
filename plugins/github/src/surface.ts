import { connectionSettings } from '../../../shared/connection-settings.js';
import { button, element, text } from '../../../shared/surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['GitHub', 'GitHub'],
  description: ['Connect a repository to watch issues and pull requests and return results to their discussions.',
    '连接一个仓库，关注 Issue 和 PR，并让 Bot 把结果写回原讨论。'],
  fields: [
    { key: 'repository', label: ['Repository (owner/repo)', '仓库（owner/repo）'] },
    { key: 'token', label: ['Personal access token', '个人访问令牌'], type: 'password' },
  ],
  guide: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
  connectedMessage: ['Connected. Choose GitHub issues and pull requests in Bot → Schedules & Watches.', '已连接。在 Bot 的「日程与关注」选择 GitHub Issue 和 PR。'],
  extra: ({ openMcpCatalog }) => {
    if (!openMcpCatalog) return;
    const section = element('section', undefined, 'vi-card');
    section.append(element('p', text('Search code and read repository discussions with the official MCP integration.',
      '可通过官方 MCP 搜索代码并阅读仓库讨论。'), 'vi-muted'),
    button(text('Open official MCP integration', '打开官方 MCP 集成'), () => openMcpCatalog('github'), true));
    return section;
  },
});
