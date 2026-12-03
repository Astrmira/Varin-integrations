import { randomUUID } from 'node:crypto';
import { parseVarinExtensionManifest, type JsonValue, type VarinCredentialAuthenticationCall, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { assertCredentialAuthentication, credentials, defineHostExtension, eventReceiver, provideEffectTool, provideTool,
  type VarinHostServiceInvocationContext, type VarinToolEffectReport } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionDocument, connectionEntries, publicConnections, record, service, string, writeConnection } from '../../../shared/host.js';
import { messagingTools } from '../../../shared/messaging-host.js';
import { application, authenticate, type App } from './oauth.js';
import { GraphError } from './graph.js';
import { Outlook } from './outlook.js';
import { OutlookCalendar, outlookCalendarEvent } from './calendar.js';
import { OneDrive } from './drive.js';

const manifest = parseVarinExtensionManifest(source);
const tool = (name: string) => service(manifest, name);
const adapter = { serviceId: tool('connection').id, version: tool('connection').version, provider: 'microsoft' };
function parts(call: VarinHostServiceInvocationContext, id: unknown, accountId?: string) {
  const selected = credentials(call.capabilities, string(id, 'Microsoft connection'), accountId);
  return async () => {
    const token = await selected.resolve(adapter);
    if (token.kind !== 'oauth' || token.provider !== adapter.provider) throw new Error('Authorize this Microsoft connection first.');
    return token;
  };
}

export default defineHostExtension(context => {
  const settings = async (call: VarinHostServiceInvocationContext) => connectionEntries(await connectionDocument(context, call.capabilities));
  const appConfig = (entries: Awaited<ReturnType<typeof settings>>, id: string) => {
    const saved = entries[id] && record(entries[id]).app;
    if (!saved) throw new Error('Connect a Microsoft Entra application first.');
    return record(saved) as App;
  };
  const mail = (input: Record<string, unknown>, call: VarinHostServiceInvocationContext) => new Outlook(parts(call, input.connectionId));
  const calendar = (input: Record<string, unknown>, call: VarinHostServiceInvocationContext) => new OutlookCalendar(parts(call, input.connectionId));
  const bind = messagingTools(context, manifest,
    (selected, target, body, call, _operationId, reads) => new Outlook(parts(call, selected.connectionId, selected.accountId)).deliver(target, body, call.signal, reads));
  const drive = async (input: Record<string, unknown>, call: VarinHostServiceInvocationContext) => {
    const id = string(input.connectionId, 'Microsoft connection');
    const config = appConfig(await settings(call), id);
    return { api: new OneDrive(parts(call, id)), path: string(config.driveFolder, 'Configured OneDrive folder') };
  };
  provideTool(context, tool('drive_accounts'), async (_raw, call) => {
    const entries = await settings(call), connected = await bind.connections(call);
    return connected.flatMap(row => {
      const folder = appConfig(entries, row.connectionId).driveFolder;
      return folder ? [{ ...row, folder }] : [];
    });
  });
  provideTool(context, tool('drive_list'), async (raw, call) => {
    const input = record(raw), { api, path } = await drive(input, call);
    return api.list(path, typeof input.folderId === 'string' ? input.folderId : undefined,
      typeof input.cursor === 'string' ? input.cursor : undefined, call.signal);
  });
  provideTool(context, tool('drive_read'), async (raw, call) => {
    const input = record(raw), { api, path } = await drive(input, call);
    const { info, file } = await api.read(path, string(input.fileId, 'OneDrive file ID'), call.signal);
    if (file.bytesBase64) await call.output({ kind: 'media', media: { media_type: file.mimeType, data_base64: file.bytesBase64 } });
    return { ...info, filename: file.filename, mimeType: file.mimeType };
  });
  provideTool(context, tool('folders'), (raw, call) => mail(record(raw), call).folders(call.signal));
  provideTool(context, tool('search'), (raw, call) => mail(record(raw), call).search(record(raw), call.signal));
  provideTool(context, tool('read'), (raw, call) => mail(record(raw), call).read(string(record(raw).id, 'Outlook message ID'), call.signal));
  provideTool(context, tool('attachment'), async (raw, call) => {
    const input = record(raw), client = mail(input, call), id = string(input.id, 'Outlook message ID');
    const file = (await client.metadata(id, call.signal)).find(row => row.id === input.attachment);
    if (!file) throw new Error('Choose an attachment returned by outlook_read.');
    const asset = await client.attachment(id, file.id, file.name, call.signal);
    if (asset.bytesBase64) await call.output({ kind: 'media', media: { media_type: asset.mimeType, data_base64: asset.bytesBase64 } });
    return { filename: asset.filename, mimeType: asset.mimeType, size: file.size };
  });
  provideEffectTool(context, tool('draft'), async (raw, call) => {
    const input = record(raw), messageId = await mail(input, call).draft(input.target, string(input.text, 'Draft text'), call.signal);
    return { status: 'applied', data: { messageId, delivery: 'draft_saved' } };
  });
  provideTool(context, tool('calendars'), (raw, call) => calendar(record(raw), call).calendars(call.signal));
  provideTool(context, tool('events'), (raw, call) => {
    const input = record(raw); return calendar(input, call).events(string(input.calendar, 'Calendar ID'), input, call.signal);
  });
  for (const action of ['create', 'update', 'delete'] as const) provideEffectTool(context, tool(action + '_event'),
    async (raw, call): Promise<VarinToolEffectReport> => {
      const input = record(raw), client = calendar(input, call);
      try {
        const data = action === 'create' ? await client.create(string(input.calendar, 'Calendar ID'), input, call.operationId, call.signal)
          : await client.edit(input.ref, action === 'update' ? input : undefined, call.signal);
        return { status: 'applied', data };
      } catch (error) {
        if (!(error instanceof GraphError)) throw error;
        return { status: error.status < 500 ? 'rejected' : 'unknown', data: { message: error.message } };
      }
    });
  const flow = (method: 'authorization' | 'complete' | 'cancel') => async ([raw]: JsonValue[], call: VarinHostServiceInvocationContext) => {
    const input = record(raw), selected = credentials(call.capabilities, string(input.connectionId, 'Connection'));
    const id = string(input.authorizationId, 'Authorization attempt');
    const state = method === 'authorization' ? await selected.read(id) : method === 'cancel' ? await selected.cancel(id)
      : await selected.reply(id, string(input.redirect, 'Callback URL'));
    return state as unknown as JsonValue;
  };
  context.services.provide(tool('connection'), {
    status: async (_args, call) => publicConnections(await connectionDocument(context, call.capabilities), call.capabilities),
    connect: async ([raw], call) => {
      const input = record(raw), app = application(input);
      const id = 'microsoft:' + randomUUID();
      await writeConnection(await connectionDocument(context, call.capabilities), id,
        { displayName: string(input.displayName, 'Connection name').trim(), app });
      return { connectionId: id };
    },
    authorize: async ([id], call) => await credentials(call.capabilities, string(id, 'Connection')).start(adapter) as unknown as JsonValue,
    authorization: flow('authorization'), complete: flow('complete'), cancel: flow('cancel'),
    authenticate: async ([raw], call) => {
      await assertCredentialAuthentication(call.capabilities);
      const auth = raw as unknown as VarinCredentialAuthenticationCall;
      return await authenticate(appConfig(await settings(call), auth.connectionId), auth, call.signal) as unknown as JsonValue;
    },
    test: async ([id], call) => {
      const config = appConfig(await settings(call), string(id, 'Connection')), access = parts(call, id);
      if (config.mail) await new Outlook(access).get('/me/mailFolders/inbox?$select=id', call.signal);
      if (config.calendar) await new OutlookCalendar(access).get('/me/calendar?$select=id', call.signal);
      if (config.driveFolder) await new OneDrive(access).root(config.driveFolder, call.signal);
      return null;
    },
    disconnect: async ([id], call) => { await credentials(call.capabilities, string(id, 'Connection')).remove(); return null; },
    connections: async ([raw], call) => {
      const available = await bind.connections(call), entries = await settings(call), mail = record(raw).sourceId === 'messages';
      return available.filter(row => { const config = appConfig(entries, row.connectionId); return mail ? config.mail : config.range; });
    },
    receive: async ([raw], call) => {
      const request = raw as unknown as VarinEventReceiveRequest;
      const account = appConfig(await settings(call), request.connectionId), owner = eventReceiver(call.capabilities);
      await owner.assertActive();
      const access = parts(call, request.connectionId, request.accountId);
      if (request.sourceId === 'messages' && account.mail) {
        const client = new Outlook(access);
        await client.watch('/me/mailFolders/inbox/messages/delta?changeType=created&$select=id,receivedDateTime', request.cursor, owner, call.signal,
          (item, baseline) => client.mailEvent(item, request.connectionId, baseline, call.signal));
      } else if (request.sourceId === 'calendar-events' && account.range) {
        const query = new URLSearchParams({ startDateTime: account.range.start, endDateTime: account.range.end });
        await new OutlookCalendar(access).watch('/me/calendarView/delta?' + query, request.cursor, owner, call.signal,
          async (item, baseline) => outlookCalendarEvent(item, request.connectionId, baseline));
      } else throw new Error('This connection is not configured for the selected watch.');
      return null;
    },
  });
});
