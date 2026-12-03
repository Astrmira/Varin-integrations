import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { connectionKey, serviceBase } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';
import { MatrixClient } from './client.js';

export default configuredBotHost(manifest, MatrixClient, {
  configure: raw => ({ base: serviceBase(raw.url, 'Matrix homeserver'), token: string(raw.token, 'Matrix access token').trim() }),
  key: (config, identity) => connectionKey(config.base, string(identity, 'Matrix user')),
  textLimit: 12_000, measure: Buffer.byteLength,
});
