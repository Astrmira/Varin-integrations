import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { connectionKey, serviceBase } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';
import { IMessageClient } from './client.js';

export default configuredBotHost(manifest, IMessageClient, {
  configure: raw => ({ base: serviceBase(raw.url, 'BlueBubbles URL'), password: string(raw.password, 'BlueBubbles password') }),
  key: config => connectionKey(config.base), textLimit: 4000,
});
