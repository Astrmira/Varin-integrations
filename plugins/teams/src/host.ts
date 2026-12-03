import manifest from '../varin.extension.json' with { type: 'json' };
import { configuredBotHost } from '../../../shared/enterprise-host.js';
import { callbackPort, connectionKey } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';
import { TeamsClient } from './client.js';

function azureId(value: unknown, label: string) {
  const id = string(value, label).trim().toLowerCase();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error(label + ' must be a Microsoft Entra UUID.');
  return id;
}

export default configuredBotHost(manifest, TeamsClient, {
  configure: raw => {
    const driveId = typeof raw.driveId === 'string' ? raw.driveId.trim() : '';
    const folderId = typeof raw.folderId === 'string' ? raw.folderId.trim() : '';
    if (Boolean(driveId) !== Boolean(folderId)) throw new Error('Enter both the SharePoint drive ID and the folder item ID.');
    return { appId: azureId(raw.appId, 'Application ID'), tenantId: azureId(raw.tenantId, 'Tenant ID'),
      secret: string(raw.secret, 'Client secret').trim(), port: callbackPort(raw.port), driveId, folderId };
  },
  key: config => connectionKey(config.tenantId, config.appId),
  textLimit: 8000,
  measure: character => Buffer.byteLength(character),
});
