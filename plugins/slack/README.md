# Slack

Receives Slack app mentions and configured message events, reads original files, and sends results and originals to the originating thread.

## Connect

Create an internal Slack app, enable Socket Mode, and create an app-level token with `connections:write`. Enable bot events for the conversations you want to watch (`app_mention`, `message.channels`, `message.groups`, `message.im`, or `message.mpim`). Grant the associated history scopes as appropriate, `app_mentions:read` for mentions, `chat:write`, and `files:read` / `files:write` for originals. Install the app in the workspace and add it to the channel. Enter both tokens in Connections → Slack.

## Receive and reply

Start a Bot watch on **Slack messages**. Select the workspace connection and optionally filter by chat, sender, or thread. In a watched conversation, ask the Bot to return the result using the incoming `replyTarget`. Slack delivers events over Socket Mode; downtime has no history backfill.

[Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) · [File upload guide](https://docs.slack.dev/messaging/working-with-files/)
