import { parseVarinExtensionManifest, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { defineHostExtension, eventReceiver, provideDeferredEffectTool, provideEffectTool, provideTool } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionKey } from '../../../shared/bot-configuration.js';
import { keyConnections } from '../../../shared/key-connections.js';
import { record, service, string } from '../../../shared/host.js';
import { Todoist, changes, type Config } from './client.js';

const manifest = parseVarinExtensionManifest(source);
const tool = (name: string) => service(manifest, name);

export default defineHostExtension(context => {
  const accounts = keyConnections<Config>(context);
  const client = async (call: Parameters<typeof accounts.resolve>[0], id: unknown, accountId?: string) =>
    new Todoist(await accounts.resolve(call, id, accountId));
  const trackedClient = async (call: Parameters<typeof accounts.resolve>[0], id: unknown, expected?: string) => {
    const { config, receipts } = await accounts.tracked(call, id, expected);
    return new Todoist(config, undefined, receipts);
  };
  provideTool(context, tool('accounts'), (_input, call) => accounts.accounts(call));
  provideTool(context, tool('project'), async (raw, call) => (await client(call, record(raw).connectionId)).project(call.signal));
  provideTool(context, tool('tasks'), async (raw, call) => {
    const input = record(raw);
    return (await client(call, input.connectionId)).list(typeof input.cursor === 'string' ? input.cursor : undefined, call.signal);
  });
  provideTool(context, tool('read'), async (raw, call) => {
    const input = record(raw);
    return (await client(call, input.connectionId)).comments(string(input.taskId, 'Todoist task ID'), call.signal);
  });
  provideEffectTool(context, tool('create'), async (raw, call) => {
    const input = record(raw), selected = await client(call, input.connectionId);
    return selected.command('item_add', { ...changes(input), content: string(input.title, 'Title'), project_id: selected.config.projectId },
      call.operationId, true, call.signal);
  });
  for (const [name, command] of [['update', 'item_update'], ['complete', 'item_close'], ['comment', 'note_add']] as const) {
    provideEffectTool(context, tool(name), async (raw, call) => {
      const input = record(raw), selected = await trackedClient(call, input.connectionId), id = string(input.taskId, 'Todoist task ID');
      const before = await selected.get(id, call.signal);
      const args = name === 'comment' ? { item_id: id, content: string(input.text, 'Comment') } : { id, ...changes(input) };
      return selected.command(command, args, call.operationId, name === 'comment', call.signal, before);
    });
  }
  provideDeferredEffectTool(context, tool('deliver'), async (raw, call) => {
    if (!call.connection) return { status: 'rejected', data: { message: 'Choose a Todoist connection for delivery.' } };
    const input = record(raw), id = string(input.taskId, 'Todoist task ID');
    const text = [input.note, ...call.reply.flatMap(part => part.kind === 'text' ? [part.text] : [])]
      .filter(value => typeof value === 'string' && value.trim()).join('\n\n');
    if (!text) return { status: 'rejected', data: { message: 'The run produced no text to post.' } };
    const selected = await client(call, call.connection.connectionId, call.connection.accountId);
    await selected.get(id, call.signal);
    return selected.command('note_add', { item_id: id, content: text }, call.operationId, true, call.signal);
  });
  context.services.provide(tool('connection'), {
    status: (_args, call) => accounts.accounts(call),
    connections: (_args, call) => accounts.connections(call),
    connect: async ([raw], call) => {
      const input = record(raw), config = { token: string(input.token, 'Todoist API token').trim(), projectId: string(input.projectId, 'Todoist project ID').trim() };
      const selected = new Todoist(config);
      const [identity, project] = await Promise.all([selected.identity(call.signal), selected.project(call.signal)]);
      return accounts.save(call, connectionKey(identity, project.id), input.displayName, { ...config, projectId: project.id });
    },
    test: async ([id], call) => { await (await client(call, id)).project(call.signal); return null; },
    disconnect: ([id], call) => accounts.disconnect(call, id),
    remove: ([id], call) => accounts.remove(call, id),
    receive: async ([raw], call) => {
      const request = raw as unknown as VarinEventReceiveRequest, owner = eventReceiver(call.capabilities);
      await owner.assertActive();
      await (await trackedClient(call, request.connectionId, request.accountId)).watch(request.cursor, request.connectionId, owner, call.signal);
      return null;
    },
  });
});
