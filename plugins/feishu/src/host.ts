import { parseVarinExtensionManifest, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { credentials, defineHostExtension, provideTool, eventReceiver,
  type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { disconnectConnection, record, removeConnection, saveKeyConnection, service, string } from '../../../shared/host.js';
import { messagingTools } from '../../../shared/messaging-host.js';
import { connectionId, destination, FeishuClient, parseCredentials } from './provider.js';
import { deliver } from './delivery.js';
import { receiveFeishu } from './inbound.js';

const manifest = parseVarinExtensionManifest(source);

async function client(call: VarinHostServiceInvocationContext, id: string, account?: string) {
  const value = await credentials(call.capabilities, id, account).resolve();
  if (value.kind !== 'api-key') throw new Error('Select a configured Feishu bot.');
  return new FeishuClient(parseCredentials(JSON.parse(value.key)));
}

export default defineHostExtension(context => {
  const { accounts, connections } = messagingTools(context, manifest, async (selected, target, parts, call, operationId, reads) =>
    deliver(await client(call, selected.connectionId, selected.accountId), destination(target), parts, operationId, call.signal, reads));
  const chats = async (input: unknown, call: VarinHostServiceInvocationContext) => {
    const args = record(input);
    return (await client(call, string(args.connectionId, 'Connection'))).chats(typeof args.cursor === 'string' ? args.cursor : undefined, call.signal);
  };
  context.services.provide(service(manifest, 'connection'), {
    status: async (_args, call) => accounts(call),
    connections: (_args, call) => connections(call),
    connect: async ([input], call) => {
      const value = parseCredentials(input);
      const label = string(record(input).displayName, 'Connection name').trim();
      const id = connectionId(value);
      await new FeishuClient(value).verify(call.signal);
      await saveKeyConnection(context, call.capabilities, id, { displayName: label }, JSON.stringify(value));
      return { connectionId: id, displayName: label, connected: true };
    },
    disconnect: async ([id], call) => {
      await disconnectConnection(context, call.capabilities, id);
      return { connected: false };
    },
    remove: ([id], call) => removeConnection(context, call.capabilities, id),
    test: async ([id], call) => {
      await (await client(call, string(id, 'Connection'))).verify(call.signal);
      return { connected: true };
    },
    chats: async ([input], call) => chats(input, call),
    receive: async ([input], call) => {
      await eventReceiver(call.capabilities).assertActive();
      const request = input as unknown as VarinEventReceiveRequest;
      await receiveFeishu(request, await client(call, request.connectionId, request.accountId), call);
      return null;
    },
  });
  provideTool(context, service(manifest, 'chats'), chats);
});
