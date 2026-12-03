import { appBotHost } from '../../../shared/bot-host.js';
import source from '../varin.extension.json' with { type: 'json' };
import { DingClient } from './client.js';

export default appBotHost(source, DingClient, 3500);
