import { parseVarinExtensionManifest, type JsonValue, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { credentials, defineHostExtension, provideDeferredEffectTool, provideEffectTool, provideTool, eventReceiver,
  type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionDocument, publicConnections, record, service, string, writeConnection } from '../../../shared/host.js';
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
  const accounts = async (call: VarinHostServiceInvocationContext) => publicConnections(await connectionDocument(context, call.capabilities), call.capabilities);
  const chats = async (input: unknown, call: VarinHostServiceInvocationContext) => {
    const args = record(input);
    return (await client(call, string(args.connectionId, 'Connection'))).chats(typeof args.cursor === 'string' ? args.cursor : undefined, call.signal);
  };
  context.services.provide(service(manifest, 'connection'), {
    status: async (_args, call) => accounts(call),
    connections: async (_args, call) => (await accounts(call)).filter(entry => entry.connected)
      .map(({ connectionId, displayName }) => ({ connectionId, displayName })),
    connect: async ([input], call) => {
      const value = parseCredentials(input);
      const label = string(record(input).displayName, 'Connection name').trim();
      const id = connectionId(value);
      await new FeishuClient(value).verify(call.signal);
      const doc = await connectionDocument(context, call.capabilities);
      await writeConnection(doc, id, { displayName: label });
      await credentials(call.capabilities, id).put(JSON.stringify(value));
      return { connectionId: id, displayName: label, connected: true };
    },
    disconnect: async ([id], call) => {
      await credentials(call.capabilities, string(id, 'Connection')).remove();
      return { connected: false };
    },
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
  provideTool(context, service(manifest, 'accounts'), (_input, call) => accounts(call));
  provideTool(context, service(manifest, 'chats'), chats);
  provideEffectTool(context, service(manifest, 'send'), async (input, call) => {
    const args = record(input);
    const selected = await client(call, string(args.connectionId, 'Connection'));
    return deliver(selected, destination(args.target), [{ kind: 'text', text: string(args.text, 'Message') }], call.operationId, call.signal);
  });
  for (const name of ['delivery', 'artifacts']) {
    provideDeferredEffectTool(context, service(manifest, name), async (input: JsonValue, call) => {
      const args = record(input);
      if (!call.connection) return { status: 'rejected', data: { delivery: 'connection_required' } };
      const selected = await client(call, call.connection.connectionId, call.connection.accountId);
      const parts = [...(typeof args.note === 'string' ? [{ kind: 'text' as const, text: args.note }] : []),
        ...call.reply, ...call.artifacts.flatMap(item => item.parts)];
      return deliver(selected, destination(args.target), parts, call.operationId, call.signal, call);
    });
  }
});
