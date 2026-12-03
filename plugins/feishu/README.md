# Feishu & Lark

Connect a tenant-owned bot on the Varin Host that will run its watches. In Feishu or Lark, create an enterprise custom app, enable the bot capability, choose long-connection event delivery, subscribe to `im.message.receive_v1`, and publish the app version to the users or groups that should reach it. Grant chat discovery, message receive, resource read, and bot send permissions for the intended use. See the [Feishu event guide](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case) and [message API guide](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1).

1. Open Connections → Feishu & Lark and enter the App ID and App Secret. Verify access and browse the conversations the bot belongs to.
2. Open the target Bot’s Schedules & Watches, pick **Feishu messages**, and choose the connection. The watch can filter by chat, sender, chat type, or topic. Use Varin’s source mapping to bind a particular conversation and authenticated sender to a task. Keep group visibility in mind when choosing what to return.
3. Send a message or a file. The event carries the exact connection and reply target. Keep follow-up instructions in the same task or provider thread. In the watch intent, ask the Bot to use `feishu_deliver` with that event’s reply target to send the finished result. For repeating delivery, the Varin chat can save a rule for the selected branch and target.

| Tool | Purpose |
| --- | --- |
| `feishu_accounts` | List your connected bot accounts. |
| `feishu_chats` | Discover chat IDs for one account, with pagination. |
| `feishu_send` | Send exact text during the task. |
| `feishu_deliver` | Deliver the final answer and any selected results after task success. |
| `feishu_deliver_artifacts` | Send specific files or history items independently of the final answer. |

Text, rich-text and standalone media are recognized on intake. The adapter reads image, video, audio and file resources from the original message. Unsupported types and missing resources stay visible in Varin with their original message identity. The long connection advertises realtime coverage. The coverage timestamp resets after reconnect, and platform history backfill is outside this adapter’s scope.

Messages receive an original-operation UUID and are acknowledged to Feishu after Varin commits their contents. The same event ID is used on provider retry. Outbound receipts report which message parts the provider accepted. Varin retains the original task and artifacts for deliveries that are incomplete or uncertain. A failed upload and an ambiguous send are distinct results.
