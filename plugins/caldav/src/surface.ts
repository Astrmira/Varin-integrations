import { connectionSettings } from '../../../shared/connection-settings.js';
import manifest from '../varin.extension.json' with { type: 'json' };

export default connectionSettings(manifest.id, manifest.contributions, {
  title: ['Calendar (CalDAV)', '日历（CalDAV）'],
  description: ['Use the CalDAV URL and credentials from your provider. For iCloud use https://caldav.icloud.com and an app-specific password. Enter a calendar name to enable watches.',
    '填写服务商提供的 CalDAV 网址和凭据。iCloud 使用 https://caldav.icloud.com 和 App 专用密码。需要关注时，再填写日历名称。'],
  guide: 'https://support.apple.com/en-us/102651',
  fields: [
    { key: 'url', label: ['CalDAV server URL', 'CalDAV 服务器网址'], type: 'url' },
    { key: 'user', label: ['Username', '用户名'] },
    { key: 'password', label: ['Password or app password', '密码或 App 专用密码'], type: 'password' },
    { key: 'calendar', label: ['Calendar for Bot watches (optional)', 'Bot 关注的日历（可选）'], optional: true },
  ],
});
