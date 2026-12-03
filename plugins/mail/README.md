# Email (IMAP/SMTP)

Connect an existing mailbox under Settings → Connections. Use the provider’s IMAP and SMTP settings and an app password where the provider requires one. Choose direct TLS or required STARTTLS. Leave SMTP blank for an incoming-only connection. The iCloud preset fills in Apple's server addresses and ports. For authentication restrictions such as OAuth-only Exchange Online, use the provider’s native integration.

Use mail_folders to find folder names, mail_search to get references, and mail_read to read messages without marking them as read. Mail references include the folder generation and UID, so a rebuilt folder cannot silently substitute another message. Use mail_attachment for a selected original, mail_flags for read/starred status, and mail_draft to save a draft. The draft operation uses the standard special-use Drafts folder or one you specify.

Choose **Incoming email** in Schedules & Watches. The first watch starts with new mail in the configured folder. Thereafter it catches up from the last committed UID. New mail imports original MIME attachments into the Varin task. If the server rebuilds the folder and changes UIDVALIDITY, Varin records the coverage break and starts from the new generation.

Copy the incoming replyTarget to reply to the original email. Each delivery sends one message with the selected files and the result together. SMTP acceptance records the accepted recipients and the Message-ID. If a connection drops during submission, search the server's Sent folder for that exact Message-ID before sending again. Whether the provider automatically files SMTP submissions in Sent depends on the account.

[IMAP specification](https://www.rfc-editor.org/rfc/rfc9051) · [Apple iCloud Mail settings](https://support.apple.com/en-us/102525)
