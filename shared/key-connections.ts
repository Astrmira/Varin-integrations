import type { JsonObject } from '@varin/extension-contract';
import { credentials, type VarinBrokeredHostContext, type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import { connectionDocument, publicConnections, string, writeConnection } from './host.js';

export function keyConnections<Config>(context: VarinBrokeredHostContext) {
  const accounts = async (call: VarinHostServiceInvocationContext) => publicConnections(await connectionDocument(context, call.capabilities), call.capabilities);
  return {
    accounts,
    connections: async (call: VarinHostServiceInvocationContext) => (await accounts(call)).filter(item => item.connected)
      .map(({ connectionId, displayName }) => ({ connectionId, displayName })),
    async resolve(call: VarinHostServiceInvocationContext, connectionId: unknown, accountId?: string) {
      const value = await credentials(call.capabilities, string(connectionId, 'Connection'), accountId).resolve();
      if (value.kind !== 'api-key') throw new Error('Select a connected account.');
      return JSON.parse(value.key) as Config;
    },
    async save(call: VarinHostServiceInvocationContext, connectionId: string, name: unknown, config: Config, settings: JsonObject = {}) {
      const displayName = string(name, 'Connection name').trim();
      const entry = credentials(call.capabilities, connectionId);
      const existing = (await entry.inspect()).connected ? await entry.resolve() : undefined;
      const key = JSON.stringify(config);
      await writeConnection(await connectionDocument(context, call.capabilities), connectionId, { ...settings, displayName });
      if (existing?.kind !== 'api-key' || existing.key !== key) await entry.put(key);
      return { connectionId, displayName, connected: true };
    },
    async disconnect(call: VarinHostServiceInvocationContext, id: unknown) {
      await credentials(call.capabilities, string(id, 'Connection')).remove();
      return null;
    },
  };
}
