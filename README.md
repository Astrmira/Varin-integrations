# Varin Integrations

Official integrations for [Varin](https://github.com/Astrmira/Varin). Each plugin builds an independent installable archive. The [plugin catalog](https://github.com/Astrmira/Varin-plugins) publishes discovery metadata after a plugin has an independently verified release.

| Plugin | What it provides |
| --- | --- |
| [Feishu & Lark](plugins/feishu/README.md) | Bot accounts, chat and original-file intake, thread replies, and delivery of selected Varin results. |
| [Google Workspace](plugins/google-workspace/README.md) | Official Tasks and Workspace document tools, scoped Drive folders, and Gmail and Calendar watches. |
| [Email (IMAP/SMTP)](plugins/mail/README.md) | Existing mail accounts, folders and flags, original MIME attachments, drafts, and SMTP delivery. Includes an iCloud Mail preset. |
| [Calendar (CalDAV)](plugins/caldav/README.md) | Calendar discovery, occurrence queries, versioned editing, and change watches for sync-enabled calendars. |
| [Microsoft 365](plugins/microsoft-365/README.md) | Outlook mail and calendar, and scoped OneDrive folders through Microsoft Graph. |
| [Todoist](plugins/todoist/README.md) | Project tasks and watches, recurring completion, and task result comments. |
| [GitHub](plugins/github/README.md) | Repository issues and pull requests, watches, result comments, and a hosted MCP preset. |
| [Notion](plugins/notion/README.md) | Project page hierarchy, Markdown reads, and result append. |
| [Feishu & Lark Docs](plugins/feishu-docs/README.md) | Scoped project folders, cloud document text, and original uploaded files. |
| [Obsidian](plugins/obsidian/README.md) | Note reads and creation in a Varin project, with links back to the vault. |
| [Telegram](plugins/telegram/README.md) | Bot API private and group messages, original files, topic routing, and task results in the same chat. |
| [WeChat](plugins/wechat/README.md) | iLink QR pairing, ClawBot private messages and original files, and replies within the platform’s delivery conditions. |
| [WeCom](plugins/wecom/README.md) | Intelligent bot long connection, private and group messages, and original-file delivery over the same connection. |
| [DingTalk](plugins/dingtalk/README.md) | Enterprise bot Stream callbacks and original files, with results returned through the robot messaging API. |
| [QQ Bot](plugins/qqbot/README.md) | Official Gateway sessions, private and group file transfer, and text and images in public guild channels. |
| [Slack](plugins/slack/README.md) | Workspace app Socket Mode, original files, and threaded replies. |
| [Microsoft Teams](plugins/teams/README.md) | Tenant bot callbacks, replies in the original chat or thread, and original files via a configured SharePoint folder. |
| [Discord](plugins/discord/README.md) | Bot Gateway, channel and thread replies, and original files. |
| [WhatsApp Business](plugins/whatsapp/README.md) | Cloud API business-number webhooks, original media, and replies. |
| [Matrix](plugins/matrix/README.md) | Sync for joined unencrypted rooms, original files, and threaded replies. |
| [Signal](plugins/signal/README.md) | Linked Signal account on a local signal-cli bridge, with chat and file transfer. |
| [iMessage](plugins/imessage/README.md) | BlueBubbles on a Mac, with iMessage chat and file transfer. |

Install an archive in Settings → Plugins, review the requested capabilities, enable the plugin, then open its settings under Connections. Configure the relevant Bot watch from Schedules & Watches. The selected Varin Host owns credentials, event cursors, task routing and delivery receipts. A phone or browser can configure that same Host.

To run a project workflow, connect its repository, task project and material folders or pages. Add the local checkout or vault through Varin’s Projects settings. A Bot watch can use Varin’s existing tool permissions for the reads and writebacks it needs to run unattended.

Maintain hosted MCP definitions in [mcp/catalog.json](mcp/catalog.json). Run `npm run catalog:mcp -- /path/to/Varin-plugins` after installing the marketplace repository's dependencies. The command updates the generated `catalog/v1.json` in the marketplace checkout for review and commit. Plugin listings continue to come from that repository's `entries/` directory. Varin and the marketplace site both read the published document. Account credentials belong on the user's Host.

## Build from source

Use Node.js 22.19 or later. While the author packages are unpublished on npm, build the SDK from [Varin commit `b7bf6ba9c`](https://github.com/Astrmira/Varin/tree/b7bf6ba9cf5c0d082d5e023626f11f3b6fc8479f) or a later compatible checkout. With Varin checked out beside this repository:

```sh
cd ../Varin
bun install --frozen-lockfile
bun run --cwd packages/extension-cli build
cd ../Varin-integrations
npm ci --ignore-scripts
npm run link:varin
npm run build
npm run check
npm test
npm run package
```

Pass the source path to `npm run link:varin -- /path/to/Varin` for other layouts. The SDK is a build dependency. The archives in `artifacts/<plugin>/<version>/` contain the compiled code and assets, so the Varin Host can install them directly. Select one plugin with `npm run package -- feishu` or `npm run package -- google-workspace`.

The compatibility range starts at Varin 0.9.59. Before publishing a plugin release, install its archive on the corresponding distributed Host and verify accounts, files and delivery receipts. The shared manifest fields can be refreshed with `npm run sync-manifests`.

## Provider acceptance

`npm run test:browser` builds fresh plugin archives in a temporary directory and runs each suite in an isolated Host. It uses the adjacent Varin checkout’s built frontend, Application Host, native kernel and Playwright Chromium. Select `messaging` for Telegram and WeChat, `enterprise` for WeCom, DingTalk and QQ Bot, `overseas` for overseas messaging, `legacy` for Feishu and Gmail, `office` for TLS IMAP/SMTP, Outlook and calendars, `work` for GitHub and project workflows, or `mcp` for the marketplace and plugin shortcuts. Set `VARIN_SOURCE` to select another Varin checkout. For a local candidate build ahead of the checkout’s package metadata, set `INTEGRATIONS_TEST_HOST_VERSION` to the version embedded in the candidate kernel.

Test through an installed archive on desktop and mobile. In a Feishu tenant, connect the bot, bind one sender and conversation, send a real file, continue the same task, and return the result to the same conversation. In Google, sign in separately to the selected Workspace endpoints and the optional Gmail watch. Read a mail thread, create a draft, handle an original-operation approval, and observe one new inbox event. Interrupt the connection and repeat a delivery event to exercise recovery and deduplication. A provider response that lacks a delivery receipt remains uncertain.

For Telegram, create a test bot with BotFather and verify a private chat and a group topic, including a file in both directions. For WeChat, pair the owner’s account, complete any verification shown by WeChat, transfer a file both ways, and verify a rejected or expired-context reply leaves the result in the original Varin task.
