import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { string } from '../../../shared/host.js';
import { DiscordClient } from './client.js';

export default configuredBotHost(manifest, DiscordClient, {
  configure: raw => string(raw.token, 'Discord bot token').trim(),
  key: (_token, identity) => 'bot:' + string(identity, 'Discord bot ID'), textLimit: 2000,
});
