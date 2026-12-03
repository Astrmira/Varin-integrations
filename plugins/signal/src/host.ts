import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { connectionKey, serviceBase } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';
import { SignalClient } from './client.js';

export default configuredBotHost(manifest, SignalClient, {
  configure: raw => {
    const base = serviceBase(raw.url, 'Signal bridge URL');
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) throw new Error('Connect to the Signal bridge on loopback. Its REST API has no built-in authentication.');
    return { base, account: string(raw.account, 'Linked Signal account').trim() };
  },
  key: config => connectionKey(config.base, config.account), textLimit: 6000,
});
