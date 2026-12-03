import { parseVarinExtensionManifest, type JsonValue, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { credentials, defineHostExtension, eventReceiver, type VarinHostServiceInvocationContext, type VarinToolEffectReport } from '@varin/extension-sdk';
import { connectionDocument, record, service, string, writeConnection } from './host.js';
import { messageParts, sendParts, type Message } from './message-delivery.js';
import { messagingTools } from './messaging-host.js';

export type AppConnection = { appId: string; secret: string; channelMode?: 'guild' };
export type EventSink = ReturnType<typeof eventReceiver>;
type ReadyMessage = Record<string, unknown>;
type Outbound = { prepare(part: Message, signal: AbortSignal): Promise<ReadyMessage>; send(part: ReadyMessage, operationId: string, index: number, signal: AbortSignal): Promise<string> };

export interface BotClient {
  verify(signal: AbortSignal): Promise<void | string>;
  receive(request: VarinEventReceiveRequest, receiver: EventSink, signal: AbortSignal): Promise<void>;
  outbound(target: unknown, signal: AbortSignal): Promise<Outbound>;
}

export function enterpriseHost(source: unknown, Client: new (app: AppConnection) => BotClient, textLimit: number,
  measure?: (character: string) => number) {
  return configuredBotHost(source, Client, {
    configure: value => ({ appId: string(value.appId, 'Application ID').trim(), secret: string(value.secret, 'Application secret').trim(),
      ...(value.channelMode === 'guild' && { channelMode: 'guild' as const }) }),
    key: app => `bot:${app.appId}${app.channelMode === 'guild' ? ':guild' : ''}`, textLimit, measure,
  });
}

export function configuredBotHost<Config>(source: unknown, Client: new (app: Config) => BotClient, options: {
  configure(value: Record<string, unknown>): NoInfer<Config>;
  key(config: Config, identity: void | string): string;
  textLimit: number;
  measure?: (character: string) => number;
}) {
  const manifest = parseVarinExtensionManifest(source);
  return defineHostExtension(context => {
    async function client(call: VarinHostServiceInvocationContext, id: string, account?: string) {
      const value = await credentials(call.capabilities, id, account).resolve();
      if (value.kind !== 'api-key') throw new Error('Select a connected bot.');
      return new Client(JSON.parse(value.key) as Config);
    }
    const tools = messagingTools(context, manifest, async (selected, target, parts, call, operationId, reads): Promise<VarinToolEffectReport> => {
      const bot = await client(call, selected.connectionId, selected.accountId);
      let outbound: Outbound | undefined;
      return sendParts(messageParts(parts, options.textLimit, call.signal, reads, options.measure), async part => {
        outbound ??= await bot.outbound(target, call.signal);
        return outbound.prepare(part, call.signal);
      }, (part, index) => outbound!.send(part, operationId, index, call.signal), call.signal);
    });
    context.services.provide(service(manifest, 'connection'), {
      status: (_args, call) => tools.accounts(call),
      connections: (_args, call) => tools.connections(call),
      connect: async ([raw], call) => {
        const value = record(raw);
        const displayName = string(value.displayName, 'Connection name').trim();
        const app = options.configure(value);
        const connectionId = options.key(app, await new Client(app).verify(call.signal));
        const entry = credentials(call.capabilities, connectionId);
        const previous = await entry.inspect();
        const key = JSON.stringify(app);
        const existing = previous.connected ? await entry.resolve() : undefined;
        await writeConnection(await connectionDocument(context, call.capabilities), connectionId, { displayName });
        if (existing?.kind !== 'api-key' || existing.key !== key) await entry.put(key);
        return { connectionId, displayName, connected: true };
      },
      test: async ([id], call) => { await (await client(call, string(id, 'Connection'))).verify(call.signal); return null; },
      disconnect: async ([id], call) => { await credentials(call.capabilities, string(id, 'Connection')).remove(); return null; },
      receive: async ([raw], call): Promise<JsonValue> => {
        const input = raw as unknown as VarinEventReceiveRequest;
        const owner = eventReceiver(call.capabilities);
        await owner.assertActive();
        await (await client(call, input.connectionId, input.accountId)).receive(input, owner, call.signal);
        return null;
      },
    });
  });
}
