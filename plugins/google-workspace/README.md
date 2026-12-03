# Google Workspace

## Workspace tools

1. Enable the relevant APIs in your Google Cloud project. Use [Google Personal mode](https://developers.google.com/workspace/guides/configure-mcp-servers#quick_setup_for_personal_use) for your own account. Mark the Desktop OAuth client for use by an AI-powered agent and enable the chosen product endpoints.
2. In **Connections → Google Workspace**, choose Gmail, Calendar, People or Tasks and enable writes on the products you want to change. Copy the generated configuration into Varin’s MCP configuration, merging the chosen entries with your existing servers. You can add an account suffix to distinguish work and personal connections. Sign in separately to each configured endpoint in Varin’s MCP page.
3. For tools that ask for a confirmation, respond in the original Varin conversation. Calls stay under the existing MCP owner. The preset uses the primary `/mcp/v1` endpoints and the product’s OAuth scopes. See [Google’s form approval guide](https://developers.google.com/workspace/guides/mcp-elicitation).

## Optional Gmail watch

Enable Gmail API in the same Google Cloud project. In the plugin settings, supply a connection name and the Desktop OAuth client JSON, open Google sign-in, then paste the entire loopback callback address from the browser. The address is `http://127.0.0.1:53682/google-workspace/callback`; copying the address works if the browser cannot open a local page. The optional watch requests Gmail read access and offline access through Varin’s credential owner. It uses its own credential because the installed plugin and MCP use distinct credential stores. Choose the same mailbox in both when a watch should trigger work that reads the thread through MCP.

In Bot → Schedules & Watches choose **Gmail inbox**, that connection, and the sender or thread filter if needed. A new watch starts at the current mailbox cursor. Events include the original Gmail message and thread IDs, sender, subject, and timestamp. The Gmail tools can read the original conversation when the Bot needs its full context.

To bring original files into Varin, enter the name of an existing Gmail label when creating the watch connection. New inbox messages carrying that label include their original attachments. Other messages still contribute only inbox metadata. Check the mailbox in the plugin settings to verify the chosen label and authorized account.

The watch polls Gmail’s [History API](https://developers.google.com/workspace/gmail/api/guides/sync). The cursor moves after Varin commits the relevant page. When Google no longer recognizes an old cursor, the watch records the new coverage start and continues from the current mailbox. Messages already removed by Gmail may have no recoverable metadata. Remove a watch’s local credential through Disconnect; the Google account’s app permissions page controls provider-side revocation.

## Optional Google Calendar watch

Enable Calendar API and choose **Google Calendar** as the watch source in Connections. Enter the exact calendar ID from its settings, or leave it blank for the selected account’s primary calendar. Authorize the watch separately for read-only event and calendar access, then choose **Google Calendar changes** in Schedules & Watches.

The first watch establishes a live baseline and saves a sync token. Later runs process changes and cancellations before advancing that token. An expired token records a coverage break. Use the existing official Calendar MCP entry for calendar search and writes. [Calendar incremental sync](https://developers.google.com/workspace/calendar/api/guides/sync)

## Project materials from Drive

Choose **Google Drive folder** in Connections and paste an existing folder link or ID. Enable Drive API in the Google Cloud project and use the same Desktop OAuth flow. The credential has Drive read permission. The native tools check that items still belong to the selected folder or one of its subfolders.

Use google_drive_list and google_drive_read to browse the folder and import material with its original link and version. Uploaded files are read as original bytes. Drive exports native Docs, Sheets, Slides and Drawings as office files or PDF. For cloud document editing and account-wide search, add the individual official Drive, Docs, Sheets or Slides MCP endpoints using the presets.
