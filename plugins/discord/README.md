# Discord

Uses the Discord bot Gateway for DMs, guild channels and threads. Returns text and original files to the same conversation.

## Connect

Create a Discord application and bot. Enable Message Content Intent in the Developer Portal. Install the bot with access to the target channels and the permissions to view channels, read history, send messages (including in threads where relevant), and attach files. Enter the bot token in Connections → Discord.

## Receive and reply

Choose **Discord messages** in a Bot watch. Use the channel or thread's Discord ID as the conversation filter, or filter by sender. Use the incoming reply target for delivery. The Gateway resumes from the last committed sequence while Discord retains the session. A new session begins live intake.

[Discord Gateway](https://docs.discord.com/developers/events/gateway)
