import type { VarinExtensionManifest } from '@varin/extension-contract';
import { provideDeferredEffectTool, provideEffectTool, provideTool, type VarinBrokeredHostContext, type VarinDeferredEffectPart,
  type VarinHostServiceInvocationContext, type VarinToolEffectReport } from '@varin/extension-sdk';
import { connectionDocument, publicConnections, record, service, string } from './host.js';
import type { NativeReads } from './message-delivery.js';

type Selection = { connectionId: string; accountId?: string };
type Deliver = (connection: Selection, target: unknown, parts: VarinDeferredEffectPart[], call: VarinHostServiceInvocationContext,
  operationId: string, reads?: NativeReads) => Promise<VarinToolEffectReport>;

export function messagingTools(context: VarinBrokeredHostContext, manifest: VarinExtensionManifest, deliver: Deliver) {
  const accounts = async (call: VarinHostServiceInvocationContext) => publicConnections(await connectionDocument(context, call.capabilities), call.capabilities);
  provideTool(context, service(manifest, 'accounts'), (_input, call) => accounts(call));
  provideEffectTool(context, service(manifest, 'send'), (input, call) => {
    const args = record(input);
    return deliver({ connectionId: string(args.connectionId, 'Connection') }, args.target,
      [{ kind: 'text', text: string(args.text, 'Message') }], call, call.operationId);
  });
  for (const name of ['delivery', 'artifacts']) {
    provideDeferredEffectTool(context, service(manifest, name), async (input, call) => {
      if (!call.connection) return { status: 'rejected', data: { delivery: 'connection_required' } };
      const args = record(input);
      const parts = [...(typeof args.note === 'string' ? [{ kind: 'text' as const, text: args.note }] : []),
        ...call.reply, ...call.artifacts.flatMap(item => item.parts)];
      return deliver(call.connection, args.target, parts, call, call.operationId, call);
    });
  }
  return {
    accounts,
    connections: async (call: VarinHostServiceInvocationContext) => (await accounts(call)).filter(entry => entry.connected)
      .map(({ connectionId, displayName }) => ({ connectionId, displayName })),
  };
}
