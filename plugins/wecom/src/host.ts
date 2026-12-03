import { appBotHost } from '../../../shared/bot-host.js';
import source from '../varin.extension.json' with { type: 'json' };
import { WeComClient } from './client.js';

export default appBotHost(source, WeComClient, 20_480, Buffer.byteLength);
