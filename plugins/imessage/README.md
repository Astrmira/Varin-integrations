# iMessage

Connects to a Mac through the community-maintained BlueBubbles server. Reads new messages and originals and returns results to existing iMessage conversations.

## Connect

On the Mac, sign in to Messages, set up BlueBubbles with its required Messages, Automation and filesystem permissions, and enter the server URL and password in Connections → iMessage. Use loopback HTTP on that Mac or a private HTTPS endpoint. Keep the password protected at the proxy, since BlueBubbles expects it in the query string.

## Receive and reply

Start a watch on **iMessage messages**. Varin starts with new messages and keeps the last processed position across restarts. Use the reply target for the existing conversation. Delivery uses BlueBubbles' AppleScript mode for text and files and works without its Private API. SMS conversations are skipped.

[BlueBubbles REST API](https://github.com/BlueBubblesApp/bluebubbles-docs/blob/master/server/developer-guides/rest-api-and-webhooks.md)
