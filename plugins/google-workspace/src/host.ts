import { randomUUID } from 'node:crypto';
import { parseVarinExtensionManifest, type VarinCredentialAuthenticationCall, type VarinEventReceiveRequest, type JsonValue } from '@varin/extension-contract';
import { assertCredentialAuthentication, credentials, defineHostExtension, eventReceiver, provideTool,
  type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionDocument, connectionEntries, publicConnections, record, service, string, writeConnection } from '../../../shared/host.js';
import { authenticateGoogle, googleDesktopClient } from './oauth.js';
import { GmailClient, watchInbox } from './gmail.js';
import { calendarInfo, calendarScope, watchCalendar } from './calendar.js';
import { Drive, driveFolderId, driveScope } from './drive.js';
import { fields } from '../../../shared/provider-network.js';

const manifest = parseVarinExtensionManifest(source);
const accountService = service(manifest, 'connection');
const adapter = { serviceId: accountService.id, version: accountService.version, provider: 'google' };
const clientKey = (connection: string) => `client:${connection}`;

async function accessToken(call: VarinHostServiceInvocationContext, id: string, account?: string) {
  const value = await credentials(call.capabilities, id, account).resolve(adapter);
  if (value.kind !== 'oauth' || value.provider !== adapter.provider) throw new Error('Authorize the Google connection first.');
  return value.accessToken;
}

export default defineHostExtension(context => {
  const accounts = async (call: VarinHostServiceInvocationContext) => publicConnections(await connectionDocument(context, call.capabilities), call.capabilities);
  const settings = async (call: VarinHostServiceInvocationContext, id: string) =>
    fields(connectionEntries(await connectionDocument(context, call.capabilities))[id]);
  const driveClient = async (call: VarinHostServiceInvocationContext, raw: unknown) => {
    const id = string(raw, 'Google connection'), config = await settings(call, id);
    return new Drive(string(config.driveFolder, 'Configured Google Drive folder'), await accessToken(call, id));
  };
  provideTool(context, service(manifest, 'drive_accounts'), async (_input, call) => {
    const entries = connectionEntries(await connectionDocument(context, call.capabilities));
    return (await accounts(call)).filter(row => row.connected && typeof fields(entries[row.connectionId]).driveFolder === 'string');
  });
  provideTool(context, service(manifest, 'drive_list'), async (raw, call) => {
    const input = record(raw), drive = await driveClient(call, input.connectionId);
    return drive.list(typeof input.folderId === 'string' ? input.folderId : undefined,
      typeof input.cursor === 'string' ? input.cursor : undefined, call.signal);
  });
  provideTool(context, service(manifest, 'drive_read'), async (raw, call) => {
    const input = record(raw), drive = await driveClient(call, input.connectionId);
    const { info, exported, file } = await drive.read(string(input.fileId, 'Google Drive file ID'), call.signal);
    if (file.bytesBase64) await call.output({ kind: 'media', media: { media_type: file.mimeType, data_base64: file.bytesBase64 } });
    return { ...info, exported, filename: file.filename, outputMimeType: file.mimeType };
  });
  const flow = (method: 'authorization' | 'complete' | 'cancel') => async ([raw]: JsonValue[], call: VarinHostServiceInvocationContext) => {
    const input = record(raw);
    const selected = credentials(call.capabilities, string(input.connectionId, 'Connection'));
    const id = string(input.authorizationId, 'Authorization attempt');
    const state = method === 'authorization' ? await selected.read(id) : method === 'cancel' ? await selected.cancel(id)
      : await selected.reply(id, string(input.redirect, 'Callback URL'));
    return state as unknown as JsonValue;
  };

  context.services.provide(accountService, {
    status: async (_args, call) => accounts(call),
    connections: async ([raw], call) => {
      const entries = connectionEntries(await connectionDocument(context, call.capabilities));
      const calendar = record(raw).sourceId === 'google-calendar';
      return (await accounts(call)).filter(entry => {
        const value = fields(entries[entry.connectionId]);
        return entry.connected && !value.driveFolder && Boolean(value.calendar) === calendar;
      })
        .map(({ connectionId, displayName }) => ({ connectionId, displayName }));
    },
    connect: async ([raw], call) => {
      const input = record(raw);
      const label = string(input.displayName, 'Connection name').trim();
      const originalsLabel = typeof input.originalsLabel === 'string' ? input.originalsLabel.trim() : '';
      const app = googleDesktopClient(input.client);
      const isCalendar = input.kind === 'calendar', calendar = typeof input.calendar === 'string' && input.calendar.trim() || 'primary';
      const driveFolder = input.kind === 'drive' ? driveFolderId(input.driveFolder) : undefined;
      const connectionId = (driveFolder ? 'drive:' : isCalendar ? 'calendar:' : 'inbox:') + randomUUID();
      const doc = await connectionDocument(context, call.capabilities);
      await writeConnection(doc, connectionId, { displayName: label,
        ...(driveFolder ? { driveFolder } : isCalendar ? { calendar } : originalsLabel ? { originalsLabel } : {}) });
      await credentials(call.capabilities, clientKey(connectionId)).put(JSON.stringify(app));
      return { connectionId, displayName: label, connected: false };
    },
    authorize: async ([id], call) => (await credentials(call.capabilities, string(id, 'Connection')).start(adapter)) as unknown as JsonValue,
    authorization: flow('authorization'),
    complete: flow('complete'),
    cancel: flow('cancel'),
    authenticate: async ([raw], call) => {
      await assertCredentialAuthentication(call.capabilities);
      const original = raw as unknown as VarinCredentialAuthenticationCall;
      const app = await credentials(call.capabilities, clientKey(original.connectionId)).resolve();
      if (app.kind !== 'api-key') throw new Error('The watch has no Google Desktop OAuth client.');
      const configured = await settings(call, original.connectionId);
      const scope = configured.driveFolder ? driveScope : configured.calendar ? calendarScope : undefined;
      return await authenticateGoogle(JSON.parse(app.key), original, call.signal, fetch, scope) as unknown as JsonValue;
    },
    test: async ([id], call): Promise<JsonValue> => {
      const connectionId = string(id, 'Connection');
      const token = await accessToken(call, connectionId);
      const { calendar, driveFolder, originalsLabel } = await settings(call, connectionId);
      if (typeof driveFolder === 'string') {
        const root = await new Drive(driveFolder, token).folder(driveFolder, call.signal);
        return { connected: true, folder: root.name };
      }
      if (typeof calendar === 'string') {
        const info = await calendarInfo(calendar, token, call.signal);
        return { connected: true, calendar: typeof info.summary === 'string' ? info.summary : calendar };
      }
      const selected = new GmailClient(token);
      const [profile] = await Promise.all([selected.profile(call.signal),
        typeof originalsLabel === 'string' ? selected.labelId(originalsLabel, call.signal) : undefined]);
      return { connected: true, email: string(profile.emailAddress, 'Gmail mailbox address') };
    },
    disconnect: async ([id], call) => {
      // Keep the saved client configuration so the same watch can reconnect using its original identity.
      await credentials(call.capabilities, string(id, 'Connection')).remove();
      return { connected: false };
    },
    receive: async ([raw], call) => {
      const request = raw as unknown as VarinEventReceiveRequest;
      const receiver = eventReceiver(call.capabilities);
      await receiver.assertActive();
      const { calendar, originalsLabel: label } = await settings(call, request.connectionId);
      if (request.sourceId === 'google-calendar') {
        const selected = string(calendar, 'Watched calendar');
        await watchCalendar(selected, request.connectionId, request.cursor, () => accessToken(call, request.connectionId, request.accountId), receiver, call.signal);
        return null;
      }
      let providerLabel: string | undefined;
      await watchInbox(request.cursor, async () => {
        const selected = new GmailClient(await accessToken(call, request.connectionId, request.accountId));
        if (typeof label !== 'string') return selected;
        providerLabel ??= await selected.labelId(label, call.signal);
        return new GmailClient(selected.token, selected.fetch, providerLabel);
      }, receiver, call.signal);
      return null;
    },
  });
});
