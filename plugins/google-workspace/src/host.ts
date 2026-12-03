import { randomUUID } from 'node:crypto';
import { parseVarinExtensionManifest, type VarinCredentialAuthenticationCall, type VarinEventReceiveRequest, type JsonValue } from '@varin/extension-contract';
import { assertCredentialAuthentication, credentials, defineHostExtension, eventReceiver,
  type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionDocument, connectionEntries, publicConnections, record, service, string, writeConnection } from '../../../shared/host.js';
import { authenticateGoogle, googleDesktopClient } from './oauth.js';
import { GmailClient, watchInbox } from './gmail.js';
import { calendarInfo, calendarScope, watchCalendar } from './calendar.js';

const manifest = parseVarinExtensionManifest(source);
const accountService = service(manifest, 'connection');
const adapter = { serviceId: accountService.id, version: accountService.version, provider: 'google' };
const clientKey = (connection: string) => `client:${connection}`;

async function accessToken(call: VarinHostServiceInvocationContext, id: string, account?: string) {
  const value = await credentials(call.capabilities, id, account).resolve(adapter);
  if (value.kind !== 'oauth' || value.provider !== adapter.provider) throw new Error('Authorize the Google watch connection first.');
  return value.accessToken;
}

export default defineHostExtension(context => {
  const accounts = async (call: VarinHostServiceInvocationContext) => publicConnections(await connectionDocument(context, call.capabilities), call.capabilities);
  const getCalendar = async (call: VarinHostServiceInvocationContext, id: string) => {
    const entries = connectionEntries(await connectionDocument(context, call.capabilities));
    const value = entries[id] && record(entries[id]).calendar;
    return typeof value === 'string' ? value : undefined;
  };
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
      return (await accounts(call)).filter(entry => entry.connected && Boolean(record(entries[entry.connectionId]).calendar) === calendar)
        .map(({ connectionId, displayName }) => ({ connectionId, displayName }));
    },
    connect: async ([raw], call) => {
      const input = record(raw);
      const label = string(input.displayName, 'Watch name').trim();
      const originalsLabel = typeof input.originalsLabel === 'string' ? input.originalsLabel.trim() : '';
      const app = googleDesktopClient(input.client);
      const isCalendar = input.kind === 'calendar', calendar = typeof input.calendar === 'string' && input.calendar.trim() || 'primary';
      const connectionId = (isCalendar ? 'calendar:' : 'inbox:') + randomUUID();
      const doc = await connectionDocument(context, call.capabilities);
      await writeConnection(doc, connectionId, { displayName: label, ...(isCalendar ? { calendar } : originalsLabel ? { originalsLabel } : {}) });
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
      const calendar = await getCalendar(call, original.connectionId);
      return await authenticateGoogle(JSON.parse(app.key), original, call.signal, fetch, calendar ? calendarScope : undefined) as unknown as JsonValue;
    },
    test: async ([id], call): Promise<JsonValue> => {
      const connectionId = string(id, 'Connection');
      const token = await accessToken(call, connectionId);
      const calendar = await getCalendar(call, connectionId);
      if (calendar) {
        const info = await calendarInfo(calendar, token, call.signal);
        return { connected: true, calendar: typeof info.summary === 'string' ? info.summary : calendar };
      }
      const selected = new GmailClient(token);
      const configured = connectionEntries(await connectionDocument(context, call.capabilities))[connectionId];
      const label = configured && record(configured).originalsLabel;
      const [profile] = await Promise.all([selected.profile(call.signal),
        typeof label === 'string' ? selected.labelId(label, call.signal) : undefined]);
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
      if (request.sourceId === 'google-calendar') {
        const selected = string(await getCalendar(call, request.connectionId), 'Watched calendar');
        await watchCalendar(selected, request.connectionId, request.cursor, () => accessToken(call, request.connectionId, request.accountId), receiver, call.signal);
        return null;
      }
      const configured = connectionEntries(await connectionDocument(context, call.capabilities))[request.connectionId];
      const label = configured && record(configured).originalsLabel;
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
