# WhatsApp Business

Receives direct chats on a WhatsApp Business Cloud API number, imports original media, and returns results and supported media through the same number.

## Connect

Set up a Meta app with WhatsApp, a Business Account, and the intended phone number. Enter the phone number ID, the access token, the Meta app secret, a verify token you choose, and an available local callback port in Connections → WhatsApp Business. For a system user token, grant the WABA asset and the `whatsapp_business_messaging` and `whatsapp_business_management` permissions so it can send messages and verify the phone number.

## Receive and reply

Start a recurring watch on **WhatsApp Business messages**. Forward the public HTTPS callback to `http://127.0.0.1:<port>/webhook` on the Varin Host, then configure the matching verify token and subscribe the app to the WhatsApp Business Account's `messages` notifications. The callback is live while a watch uses the connection. Meta applies its customer service window and media types to replies. Template sends and consumer WhatsApp login are outside this Cloud API integration.

[WhatsApp Business webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview/) · [Business-scoped user IDs](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids)
