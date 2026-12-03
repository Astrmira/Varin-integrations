import type { JsonValue, VarinExtensionManifest } from '@varin/extension-contract';
import { provideDeferredEffectTool, provideEffectTool, provideTool, type VarinBrokeredHostContext, type VarinDeferredEffectPart,
  type VarinHostServiceInvocationContext, type VarinToolEffectReport } from '@varin/extension-sdk';
import { connectionAccounts, service, string } from './host.js';
import type { NativeReads } from './message-delivery.js';

type Selection = { connectionId: string; accountId?: string };
type Deliver = (connection: Selection, target: unknown, parts: VarinDeferredEffectPart[], call: VarinHostServiceInvocationContext,
  operationId: string, reads?: NativeReads) => Promise<VarinToolEffectReport>;

export function messagingTools(context: VarinBrokeredHostContext, manifest: VarinExtensionManifest, deliver: Deliver) {
  const bindings = connectionAccounts(context);
  const { accounts } = bindings;
  provideTool(context, service(manifest, 'accounts'), (_input, call) => accounts(call));
  provideEffectTool(context, service(manifest, 'send'), (input, call) => {
    const { connectionId, target, text } = input as { connectionId: string; target: JsonValue; text: string };
    return deliver({ connectionId }, target, [{ kind: 'text', text: string(text, 'Message') }], call, call.operationId);
  });
  for (const name of ['delivery', 'artifacts']) {
    provideDeferredEffectTool(context, service(manifest, name), async (input, call) => {
      if (!call.connection) return { status: 'rejected', data: { delivery: 'connection_required' } };
      const { note, target } = input as { note?: string; target: JsonValue };
      const parts = [...(note !== undefined ? [{ kind: 'text' as const, text: note }] : []),
        ...call.reply, ...call.artifacts.flatMap(item => item.parts)];
      return deliver(call.connection, target, parts, call, call.operationId, call);
    });
  }
  return bindings;
}
