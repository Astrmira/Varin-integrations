# Matrix

Uses the Matrix Client-Server API to follow messages in joined, unencrypted rooms and return text and original files, including threaded replies.

## Connect

Use a dedicated Matrix account with an access token. Join the target rooms and grant the account the normal permissions to post. Enter its homeserver URL and token in Connections → Matrix. Use a homeserver with the authenticated media download endpoint.

## Receive and reply

Start a watch on **Matrix messages**. A new watch begins with live messages. The plugin resumes incremental sync using the committed token. A Matrix server can mark an incremental response as limited after downtime. Encrypted rooms require a full Matrix cryptographic client and are outside this integration.

[Matrix Client-Server API](https://spec.matrix.org/latest/client-server-api/)
