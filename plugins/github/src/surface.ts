import { enterpriseSettings } from '../../../shared/enterprise-surface.js';
import manifest from '../varin.extension.json' with { type: 'json' };
import catalog from '../../../mcp/catalog.json' with { type: 'json' };

const github = catalog.find(entry => entry.id === 'github')!;

export default enterpriseSettings(manifest.id, manifest.contributions, {
  title: ['GitHub', 'GitHub'],
  description: ['Connect a repository to watch issues and pull requests and return results to their discussions.',
    '连接一个仓库，关注 Issue 和 PR，并让 Bot 把结果写回原讨论。'],
  fields: [
    { key: 'repository', label: ['Repository (owner/repo)', '仓库（owner/repo）'] },
    { key: 'token', label: ['Personal access token', '个人访问令牌'], type: 'password' },
  ],
  guide: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
  connectedMessage: ['Connected. Choose GitHub issues and pull requests in Bot → Schedules & Watches.', '已连接。在 Bot 的「日程与关注」选择 GitHub Issue 和 PR。'],
  mcpPreset: {
    catalogId: github.id,
    title: ['Copy GitHub MCP configuration', '复制 GitHub MCP 配置'],
    instructions: ['For more repository reads, add GitHub’s hosted MCP server in Settings → MCP and authorize it there.',
      '还需要仓库搜索、代码读取时，可在「设置 → MCP」添加 GitHub 官方服务并单独授权。'],
    config: { mcpServers: { 'github-project': { type: 'http', url: github.url, headers: github.headers } } },
  },
});
