# Signal

Connects a linked Signal account through the community-maintained signal-cli REST bridge. Supports direct and group messages, originals, and delivery to the same chat.

## Connect

Run [signal-cli-rest-api](https://github.com/bbernhard/signal-cli-rest-api) in `json-rpc` mode. Pair it as a linked device for the dedicated account. Keep the bridge on the Varin Host's loopback interface because its REST API lacks built-in authentication. For a remote bridge use an authenticated local tunnel. Enter the loopback bridge URL and linked account identifier in Connections → Signal.

## Receive and reply

Start a watch on **Signal messages**. View-once content is skipped. The Signal bridge provides a live stream and can miss events while disconnected. This is a community bridge and uses the permissions of the linked account.

[signal-cli REST bridge](https://github.com/bbernhard/signal-cli-rest-api)
