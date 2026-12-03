import { parseVarinExtensionManifest } from '@varin/extension-contract';
import { defineHostExtension, provideDeferredEffectTool, provideEffectTool, provideTool } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionKey } from '../../../shared/bot-configuration.js';
import { providerEffect } from '../../../shared/connected-http.js';
import { keyConnections } from '../../../shared/key-connections.js';
import { record, service, string } from '../../../shared/host.js';
import { Notion, pageId, type Config } from './client.js';

const manifest = parseVarinExtensionManifest(source);
const tool = (name: string) => service(manifest, name);
const uncertain = 'Notion did not confirm the append. Check the page before trying again.';

export default defineHostExtension(context => {
  const accounts = keyConnections<Config>(context);
  const client = async (call: Parameters<typeof accounts.resolve>[0], id: unknown, accountId?: string) =>
    new Notion(await accounts.resolve(call, id, accountId));
  provideTool(context, tool('accounts'), (_input, call) => accounts.accounts(call));
  provideTool(context, tool('pages'), async (raw, call) => {
    const input = record(raw), path = Array.isArray(input.path) ? input.path.map(pageId) : [];
    return (await client(call, input.connectionId)).tree.list(path, typeof input.cursor === 'string' ? input.cursor : undefined, call.signal);
  });
  provideTool(context, tool('read'), async (raw, call) => {
    const input = record(raw);
    return (await client(call, input.connectionId)).markdown(input.ref, call.signal);
  });
  provideEffectTool(context, tool('append'), async (raw, call) => {
    const input = record(raw), selected = await client(call, input.connectionId);
    const text = string(input.markdown, 'Markdown to append');
    const meta = await selected.selected(input.ref, call.signal);
    return providerEffect(() => selected.append(meta, text, call.signal), uncertain);
  });
  provideDeferredEffectTool(context, tool('deliver'), async (raw, call) => {
    if (!call.connection) return { status: 'rejected', data: { message: 'Choose a Notion connection for delivery.' } };
    const input = record(raw);
    const text = [input.note, ...call.reply.flatMap(part => part.kind === 'text' ? [part.text] : [])]
      .filter(value => typeof value === 'string' && value.trim()).join('\n\n');
    if (!text) return { status: 'rejected', data: { message: 'The run produced no text to append.' } };
    const selected = await client(call, call.connection.connectionId, call.connection.accountId);
    const meta = await selected.selected(input.ref, call.signal);
    return providerEffect(() => selected.append(meta, text, call.signal), uncertain);
  });
  context.services.provide(tool('connection'), {
    status: (_args, call) => accounts.accounts(call),
    connect: async ([raw], call) => {
      const input = record(raw), config = { root: pageId(input.page), token: string(input.token, 'Notion integration token').trim() };
      const selected = new Notion(config), meta = await selected.meta(config.root, call.signal);
      const bot = await selected.http.json('users/me', call.signal);
      return accounts.save(call, connectionKey(string(bot.id, 'Notion integration ID'), meta.id), input.displayName, config);
    },
    test: async ([id], call) => { const selected = await client(call, id); await selected.meta(selected.config.root, call.signal); return null; },
    disconnect: ([id], call) => accounts.disconnect(call, id),
    remove: ([id], call) => accounts.remove(call, id),
  });
});
