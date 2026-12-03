# Microsoft 365

Register a public client application in Microsoft Entra. Under **Mobile and desktop applications**, register http://localhost:53683/microsoft-365/callback. Add delegated User.Read, Mail.ReadWrite and Mail.Send for mail, and Calendars.ReadWrite for calendars. Tenant policy may require admin consent. Use the Microsoft public cloud and an account supported by the app registration. In Settings → Connections → Microsoft 365, enter the app and optional tenant ID, select mail or calendar access, and finish Microsoft sign-in.

Use outlook_folders, outlook_search and outlook_read to inspect mail. Save a draft or send a reply to its original Outlook message. Task delivery creates one draft with the selected originals and submits it through Graph. Graph's acceptance means it queued the send. Read the returned immutable message ID to check whether it is still a draft or has moved to Sent Items before sending again.

Use outlook_calendars and outlook_events to query calendars and recurring occurrences. Create, update and delete events. For a primary calendar watch, enter a date range in the connection. Choose **Outlook inbox** or **Outlook calendar changes** in Bot → Schedules & Watches. Mail watches track new messages in Inbox. Calendar watches track changes in the chosen range. A removed item might have left the range rather than been deleted.

[Immutable Outlook IDs](https://learn.microsoft.com/en-us/graph/outlook-immutable-id) · [Calendar change tracking](https://learn.microsoft.com/en-us/graph/delta-query-events)

## Project materials from OneDrive

Include delegated Files.Read in the Entra app. Choose **OneDrive folder only**, or add a folder path to an Outlook connection. Enter the path relative to your OneDrive, for example Projects/Varin. Enter a single slash only when you want the whole drive as the connected folder. Authorize the new connection so Microsoft includes the file-reading scope.

Use onedrive_accounts and onedrive_list to locate files inside the connected folder. Use onedrive_read to bring the original bytes into Varin with the source link and version. A file moved outside that folder must be reopened from a connection that covers its new location. [OneDrive folder listing](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children?view=graph-rest-1.0)
