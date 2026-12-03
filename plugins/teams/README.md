# Microsoft Teams

Receives messages addressed to an installed Teams bot, imports supported original files and posts results to the incoming conversation or channel thread.

## Connect

Register a single-tenant Microsoft Entra app and an Azure Bot in the Microsoft public cloud with the Microsoft Teams channel enabled. Give the Teams app manifest the personal, group chat or team scopes you need, then install it in those contexts. Enter the app ID, tenant ID, client secret, and an available local port in Connections → Microsoft Teams.

## Receive and reply

Create a recurring watch on **Microsoft Teams messages**. In your HTTPS reverse proxy, forward the bot's Messaging endpoint to `http://127.0.0.1:<port>/webhook` on the Varin Host. The listener exists while a watch uses the connection. The plugin checks the signed Bot Connector token and the configured tenant. It receives DM attachments the bot can download and supported hosted images. If you want file delivery, give the application write access to an existing SharePoint folder, enter its drive and item IDs, and ensure the receiving users can read the folder. Varin uploads the original and sends the existing-access link to Teams. Channel messages arrive according to the Teams app's permissions, typically when mentioned.

[Bot Connector authentication](https://learn.microsoft.com/bot-framework/rest-api/bot-framework-rest-connector-authentication) · [Teams files](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/bots-filesv4)
