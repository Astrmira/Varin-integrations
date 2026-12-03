# QQ Bot

1. Create a bot on the QQ Open Platform and enable the target conversation type. In **Varin Settings → QQ Bot**, enter the App ID and App Secret and choose **Private chats and groups** or **Public guild channels**. Varin requests only the Gateway events for that selection. See the [official QQ Bot SDK guide](https://github.com/tencent-connect/qqbot-nodejs/blob/main/USAGE.md).
2. In your Varin Bot’s **Schedules & Watches**, select **QQ Bot messages** and choose the connection. Filter by chat, sender, or conversation type when needed. Enable **Keep watching** to continue tasks through later messages in that chat.
3. Send the bot a private message or use a supported group or public-channel mention. The event carries the original sender, conversation and message ID. Use `qqbot_deliver` with its `replyTarget` and connection to send the final answer and selected files back. QQ decides whether it will still accept a reply to that message.

`qqbot_send` sends exact text. `qqbot_deliver_artifacts` sends selected results. Private and group delivery use QQ’s file upload API, including chunked upload when the file exceeds its one-shot limit. Public guild channels receive original attachments and support sending text and images; other selected outbound files stay in Varin. The actual bot’s permissions and message windows govern delivery. A missing send receipt leaves an uncertain outcome.

Gateway sessions resume from the last event committed to Varin. When QQ expires that session, the adapter starts fresh and reports the new coverage boundary. This source does not read historical messages outside the Gateway’s recovery window.
