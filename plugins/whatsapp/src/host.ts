import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { callbackPort } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';
import { phoneNumber, WhatsAppClient } from './client.js';

export default configuredBotHost(manifest, WhatsAppClient, {
  configure: raw => ({ phoneId: phoneNumber(raw.phoneId, 'WhatsApp business phone number ID'),
    token: string(raw.token, 'WhatsApp access token').trim(), appSecret: string(raw.appSecret, 'Meta app secret').trim(),
    verifyToken: string(raw.verifyToken, 'Webhook verify token').trim(), port: callbackPort(raw.port) }),
  key: config => 'bot:' + config.phoneId,
  textLimit: 4096,
});
