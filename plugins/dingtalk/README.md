# DingTalk

1. Create an enterprise application robot, enable Stream mode, and publish the app to the intended users. Grant permission to receive robot messages, download/upload media, and send robot messages to the chosen private chats or groups. Enter the app’s Client ID and Client Secret in **Varin Settings → DingTalk**. See the [official Stream SDK](https://github.com/open-dingtalk/dingtalk-stream-sdk-nodejs) and [DingTalk Open Platform](https://open.dingtalk.com/).
2. In your Varin Bot’s **Schedules & Watches**, select **DingTalk messages** and the connection. Filter by chat ID, authenticated sender, or conversation type. Enable **Keep watching** to continue tasks across subsequent messages.
3. Send or mention the robot in a supported conversation. DingTalk sends original media for the message types supported in that conversation. Use `dingtalk_deliver` with the event’s `replyTarget` and connection to return results. Direct delivery addresses an enterprise member ID and group delivery addresses the original conversation ID. A direct event without a staff ID remains readable in Varin.

`dingtalk_send` sends exact text and `dingtalk_deliver_artifacts` sends selected results alone. The bot sends text and original files through the enterprise robot message APIs. Those APIs have their own permissions and return a `processQueryKey` for acceptance. The plugin leaves the task and files in Varin if the provider declines the send.

Stream callback ACK follows Varin’s durable event commit. An ACK is separate from a task reply. Stream reconnects through the official gateway, and this connection covers incoming live callbacks without importing historical chat logs.
