import { applicationKeys, configuredBotHost } from '../../../shared/bot-host.js';
import source from '../varin.extension.json' with { type: 'json' };
import { QQClient } from './client.js';

export default configuredBotHost(source, QQClient, {
  configure: value => ({ ...applicationKeys(value), ...(value.channelMode === 'guild' && { channelMode: 'guild' as const }) }),
  key: app => `bot:${app.appId}${app.channelMode === 'guild' ? ':guild' : ''}`,
  textLimit: 2000,
});
