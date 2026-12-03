import type { JsonObject } from '@varin/extension-contract';
import { credentials, type VarinBrokeredHostContext, type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import { connectionAccounts, disconnectConnection, removeConnection, saveKeyConnection, string } from './host.js';
import { writeReceipts } from './write-receipts.js';

export function keyConnections<Config>(context: VarinBrokeredHostContext) {
  const resolve = async (call: VarinHostServiceInvocationContext, connectionId: unknown, accountId?: string) => {
    const value = await credentials(call.capabilities, string(connectionId, 'Connection'), accountId).resolve();
    if (value.kind !== 'api-key') throw new Error('Select a connected account.');
    return JSON.parse(value.key) as Config;
  };
  return {
    ...connectionAccounts(context),
    resolve,
    async tracked(call: VarinHostServiceInvocationContext, id: unknown, expected?: string) {
      const connection = string(id, 'Connection');
      const account = expected ?? (await credentials(call.capabilities, connection).inspect()).account;
      if (!account) throw new Error('Select a connected account.');
      const config = await resolve(call, connection, account);
      return { config, receipts: await writeReceipts(context, call.capabilities, connection, account) };
    },
    async save(call: VarinHostServiceInvocationContext, connectionId: string, name: unknown, config: Config, settings: JsonObject = {}) {
      const displayName = string(name, 'Connection name').trim();
      await saveKeyConnection(context, call.capabilities, connectionId, { ...settings, displayName }, JSON.stringify(config));
      return { connectionId, displayName, connected: true };
    },
    disconnect: (call: VarinHostServiceInvocationContext, id: unknown) => disconnectConnection(context, call.capabilities, id),
    remove: (call: VarinHostServiceInvocationContext, id: unknown) => removeConnection(context, call.capabilities, id),
  };
}
