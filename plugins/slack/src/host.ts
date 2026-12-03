import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { string } from '../../../shared/host.js';
import { SlackClient } from './client.js';

export default configuredBotHost(manifest, SlackClient, {
  configure: raw => ({ botToken: string(raw.botToken, 'Slack bot token').trim(), appToken: string(raw.appToken, 'Slack app token').trim() }),
  key: (_config, identity) => 'bot:' + string(identity, 'Slack installation ID'), textLimit: 4000,
});
