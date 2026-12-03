# GitHub

Create a connection for a repository on GitHub.com. Use a fine-grained personal access token scoped to that repository. Enable Issues and Pull requests read access for reading and watches. Grant Issues write access to create issues or comment on them, and the applicable Pull requests write access to comment on pull requests. GitHub applies token permissions to all calls.

Use the repository tools to list or inspect issues, pull requests, conversation comments and changed files. Choose **GitHub issues and pull requests** in Bot → Schedules & Watches to follow the selected repository. It resumes from the last committed update time. The listing exposes the latest state, so intermediate edits can coalesce. Result comments carry an invisible origin marker so the watch can skip updates caused by this connection’s own replies.

Use github_deliver to post the final answer in the originating issue or pull request. For source code and Git operations, add the existing local checkout as a Varin project. **Open official MCP integration** opens the read-only GitHub entry in Settings → MCP, where you can supply a GitHub token. The MCP connection is separate from the repository watch. Older Hosts offer the generated configuration for manual setup. [GitHub MCP configuration](https://github.com/github/github-mcp-server/blob/main/docs/server-configuration.md)
