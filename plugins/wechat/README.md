# WeChat

1. Open **Settings → WeChat** in Varin. Display the code, scan with your own WeChat account and confirm on your phone. If WeChat shows a numeric verification code, enter it on the same page. Use the [Tencent iLink protocol reference](https://github.com/Tencent/openclaw-weixin/blob/ffc7ae1686e84da944579af37f4fbef522183688/docs/protocol.md) for the supported client flow. On the same phone, save the QR image to your album and scan it from WeChat.
2. Open the target Bot’s **Schedules & Watches**, pick **WeChat private messages**, and select the paired connection. Choose **Keep watching** for later messages and **Create a Bot conversation for each new source object** to route them to the same Bot conversation. The pairing authorizes the scanning account for this bot.
3. Send a text, image, voice message, video or file in the ClawBot private chat. Include in the watch instructions that the Bot should use `wechat_deliver` with the incoming event’s `replyTarget` and connection to return the result in that same chat.

`wechat_send` sends exact text. `wechat_deliver` returns the final answer and selected files after a successful task. `wechat_deliver_artifacts` sends only selected results. The adapter uploads results as files to preserve their bytes. Incoming audio is preserved in the format WeChat supplies, with a transcript when WeChat provides one.

To return an incoming original, read the attachment with Varin’s `file_read` and pass its returned file reference in the delivery’s artifact list.

The plugin uses iLink’s private Bot channel. The account must support ClawBot and be paired by its owner. Each incoming message carries a reply target for the same conversation. WeChat decides when that target can accept a reply. If a delivery is declined, the result remains in Varin. Send a new WeChat message and request the same result again using the new reply target. An uncertain provider response is recorded separately from a rejection.

The saved provider cursor resumes after Varin has committed the messages. History coverage depends on what iLink retains. Re-select the connection in existing watches after pairing again. WeChat history, group access, arbitrary contacts and proactive messages without a prior private conversation are outside this connection. Disconnecting from Varin stops its receiver; manage the provider-side ClawBot connection in WeChat.
