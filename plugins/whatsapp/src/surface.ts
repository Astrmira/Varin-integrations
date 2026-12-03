import manifest from '../varin.extension.json' with { type: 'json' };
import { connectionSettings } from '../../../shared/connection-settings.js';

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ["WhatsApp Business","WhatsApp Business"],
  guide: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview/',
  description: [
    "Connect a Cloud API business number. Forward its HTTPS callback to /webhook on the local port below.",
    "连接 Cloud API 商业号码，并将 HTTPS 回调转发到下方端口的 /webhook。",
  ],
  fields: [
    { key: 'phoneId', label: ["Business phone number ID","商业号码 ID"] },
    { key: 'token', label: ["Access token","访问令牌"], type: 'password' },
    { key: 'appSecret', label: ["Meta app secret","Meta 应用密钥"], type: 'password' },
    { key: 'verifyToken', label: ["Webhook verify token","回调验证令牌"], type: 'password' },
    { key: 'port', label: ["Local webhook port","本地回调端口"], type: 'number' },
  ],
});
