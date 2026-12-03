# Calendar (CalDAV)

Connect a CalDAV server or calendar URL, username and password in Settings → Connections. For iCloud, use https://caldav.icloud.com with your Apple Account and an app-specific password. Mail credentials and calendar connections are configured separately.

List calendars and query events within a time range. Queries expand recurring occurrences by default. Use an unexpanded query to select a recurring series for editing. Changes and deletions require the current version returned by the server. If another client changed the resource, read it again before deciding what to write. All-day events use dates and an exclusive end date. Timed events use RFC 3339 with a time zone offset.

If the server offers a sync token, enter the exact calendar name to enable **CalDAV calendar changes** in Bot → Schedules & Watches. The watch starts with live changes, resumes from the saved server token, and reports a coverage break if the server rejects that token. A change can be an added or updated resource, or a deletion. The server supplies the version and any available modification time.

[CalDAV](https://www.rfc-editor.org/rfc/rfc4791) · [WebDAV collection synchronization](https://www.rfc-editor.org/rfc/rfc6578)
