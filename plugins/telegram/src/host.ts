import { parseVarinExtensionManifest, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { credentials, defineHostExtension, eventReceiver, type VarinHostServiceInvocationContext } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionDocument, record, service, string, writeConnection } from '../../../shared/host.js';
import { messageParts, sendParts } from '../../../shared/message-delivery.js';
import { messagingTools } from '../../../shared/messaging-host.js';
import { destination, TelegramClient } from './provider.js';
import { receiveTelegram } from './inbound.js';

const manifest = parseVarinExtensionManifest(source);

async function client(call: VarinHostServiceInvocationContext, id: string, account?: string) {
  const value = await credentials(call.capabilities, id, account).resolve();
  if (value.kind !== 'api-key') throw new Error('Select a connected Telegram bot.');
  return new TelegramClient(value.key);
}

export default defineHostExtension(context => {
  const tools = messagingTools(context, manifest, async (selected, target, parts, call, _operationId, reads) => {
    const bot = await client(call, selected.connectionId, selected.accountId);
    const chat = destination(target);
    return sendParts(messageParts(parts, 4096, call.signal, reads), async part => bot.prepare(chat, part),
      prepared => bot.send(prepared, call.signal), call.signal);
  });
  context.services.provide(service(manifest, 'connection'), {
    status: (_args, call) => tools.accounts(call),
    connections: (_args, call) => tools.connections(call),
    connect: async ([raw], call) => {
      const args = record(raw);
      const token = string(args.token, 'Bot token').trim();
      if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('Paste the bot token issued by Telegram’s BotFather.');
      const me = await new TelegramClient(token).verify(call.signal);
      const connectionId = `bot:${me.id}`, displayName = `@${me.username}`;
      await writeConnection(await connectionDocument(context, call.capabilities), connectionId, { displayName });
      await credentials(call.capabilities, connectionId).put(token);
      return { connectionId, displayName, connected: true };
    },
    test: async ([raw], call) => (await client(call, string(raw, 'Connection'))).verify(call.signal),
    chat: async ([raw], call) => {
      const args = record(raw);
      return (await client(call, string(args.connectionId, 'Connection'))).chat(args.chatId, call.signal);
    },
    disconnect: async ([raw], call) => {
      await credentials(call.capabilities, string(raw, 'Connection')).remove();
      return null;
    },
    receive: async ([raw], call) => {
      const request = raw as unknown as VarinEventReceiveRequest;
      const receiver = eventReceiver(call.capabilities);
      await receiver.assertActive();
      await receiveTelegram(request.cursor, request.connectionId, await client(call, request.connectionId, request.accountId), receiver, call.signal);
      return null;
    },
  });
});
