import { parseVarinExtensionManifest, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { defineHostExtension, eventReceiver, provideEffectTool, provideTool, type VarinToolEffectReport } from '@varin/extension-sdk';
import manifestSource from '../varin.extension.json' with { type: 'json' };
import { keyConnections } from '../../../shared/key-connections.js';
import { connectionKey } from '../../../shared/bot-configuration.js';
import { calendarRange } from '../../../shared/calendar-time.js';
import { connectionDocument, connectionEntries, record, service, string } from '../../../shared/host.js';
import { config, DavError, type Config } from './dav.js';
import { Calendar } from './calendar.js';

const manifest = parseVarinExtensionManifest(manifestSource);
const tool = (suffix: string) => service(manifest, suffix);

async function connect(input: Config, signal: AbortSignal): Promise<Config> {
  const { home } = await new Calendar(input).discover(signal);
  const value = { ...input, home };
  const list = await new Calendar(value).calendars(signal);
  if (input.calendar) {
    const selected = list.filter(row => row.calendar === input.calendar || row.name === input.calendar);
    if (selected.length !== 1) throw new Error('Enter the exact name or URL of one calendar. Available: ' + list.map(row => row.name).join(', '));
    if (!selected[0]!.syncToken) throw new Error('This calendar does not support incremental watches. Clear the watch field to connect it for search and editing.');
    value.calendar = selected[0]!.calendar;
  }
  return value;
}

export default defineHostExtension(context => {
  const accounts = keyConnections<Config>(context);
  const settings = async (call: Parameters<typeof accounts.accounts>[0]) => connectionEntries(await connectionDocument(context, call.capabilities));
  const watchedCalendar = (entries: Awaited<ReturnType<typeof settings>>, id: string) => {
    const calendar = entries[id] && record(entries[id]).calendar;
    return typeof calendar === 'string' ? calendar : undefined;
  };
  provideTool(context, tool('accounts'), (_raw, call) => accounts.accounts(call));
  provideTool(context, tool('calendars'), async (raw, call) => new Calendar(await accounts.resolve(call, record(raw).connectionId)).calendars(call.signal));
  provideTool(context, tool('events'), async (raw, call) => {
    const input = record(raw), client = new Calendar(await accounts.resolve(call, input.connectionId));
    return client.query(string(input.calendar, 'Calendar'), calendarRange(input.start, input.end), input.expand !== false, call.signal);
  });
  for (const action of ['create', 'update', 'delete'] as const) provideEffectTool(context, tool(action + '_event'),
    async (raw, call): Promise<VarinToolEffectReport> => {
      const input = record(raw), client = new Calendar(await accounts.resolve(call, input.connectionId));
      try {
        const data = action === 'create' ? await client.create(string(input.calendar, 'Calendar'), input, call.operationId, call.signal)
          : await client.edit(input.ref, action === 'update' ? input : undefined, call.signal);
        return { status: 'applied', data };
      } catch (error) {
        const rejected = error instanceof DavError && error.status < 500;
        return { status: rejected ? 'rejected' : 'unknown', data: { message: error instanceof DavError ? error.message : 'The calendar did not confirm the change.' } };
      }
    });
  context.services.provide(tool('connection'), {
    status: (_args, call) => accounts.accounts(call),
    connections: async (_args, call) => {
      const entries = await settings(call);
      return (await accounts.connections(call)).filter(row => watchedCalendar(entries, row.connectionId));
    },
    connect: async ([raw], call) => {
      const input = record(raw), { calendar, ...value } = await connect(config(input), call.signal);
      return accounts.save(call, connectionKey(value.base, value.user, calendar ?? ''), input.displayName, value, calendar ? { calendar } : {});
    },
    test: async ([raw], call) => {
      const id = string(raw, 'Connection'), calendar = watchedCalendar(await settings(call), id);
      await connect({ ...await accounts.resolve(call, id), calendar }, call.signal);
      return null;
    },
    disconnect: ([id], call) => accounts.disconnect(call, id),
    receive: async ([raw], call) => {
      const input = raw as unknown as VarinEventReceiveRequest, owner = eventReceiver(call.capabilities);
      await owner.assertActive();
      const calendar = watchedCalendar(await settings(call), input.connectionId);
      const auth = await accounts.resolve(call, input.connectionId, input.accountId);
      await new Calendar({ ...auth, calendar }).watch(input.cursor, owner, call.signal);
      return null;
    },
  });
});
