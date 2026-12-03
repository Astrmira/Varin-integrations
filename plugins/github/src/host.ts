import { parseVarinExtensionManifest, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { defineHostExtension, eventReceiver, provideDeferredEffectTool, provideEffectTool, provideTool } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionKey } from '../../../shared/bot-configuration.js';
import { providerEffect } from '../../../shared/connected-http.js';
import { keyConnections } from '../../../shared/key-connections.js';
import { record, service, string } from '../../../shared/host.js';
import { GitHub, numberOf, repoName, type Config } from './client.js';

const manifest = parseVarinExtensionManifest(source);
const tool = (name: string) => service(manifest, name);
const uncertain = 'GitHub did not confirm the write. Check the issue or pull request before trying again.';

export default defineHostExtension(context => {
  const accounts = keyConnections<Config>(context);
  const client = async (call: Parameters<typeof accounts.resolve>[0], id: unknown, accountId?: string) =>
    new GitHub(await accounts.resolve(call, id, accountId));
  const trackedClient = async (call: Parameters<typeof accounts.resolve>[0], id: unknown, expected?: string) => {
    const { config, receipts } = await accounts.tracked(call, id, expected);
    return new GitHub(config, undefined, receipts);
  };
  provideTool(context, tool('accounts'), (_input, call) => accounts.accounts(call));
  provideTool(context, tool('repository'), async (raw, call) => (await client(call, record(raw).connectionId)).repository(call.signal));
  provideTool(context, tool('items'), async (raw, call) => {
    const input = record(raw);
    return (await client(call, input.connectionId)).list(typeof input.state === 'string' ? input.state : 'open', Number(input.page ?? 1), call.signal);
  });
  provideTool(context, tool('read'), async (raw, call) => {
    const input = record(raw);
    return (await client(call, input.connectionId)).read(numberOf(input.number), Number(input.commentsPage ?? 1), call.signal);
  });
  provideTool(context, tool('pull_files'), async (raw, call) => {
    const input = record(raw);
    return (await client(call, input.connectionId)).pullFiles(numberOf(input.number), Number(input.page ?? 1), call.signal);
  });
  provideEffectTool(context, tool('create_issue'), async (raw, call) => {
    const input = record(raw), selected = await client(call, input.connectionId), title = string(input.title, 'Title');
    const body = typeof input.body === 'string' ? input.body : '';
    return providerEffect(() => selected.create(title, body, call.signal), uncertain);
  });
  provideEffectTool(context, tool('comment'), async (raw, call) => {
    const input = record(raw), selected = await trackedClient(call, input.connectionId), number = numberOf(input.number), text = string(input.text, 'Comment');
    return providerEffect(() => selected.comment(number, text, call.signal, call.operationId), uncertain);
  });
  provideDeferredEffectTool(context, tool('deliver'), async (raw, call) => {
    if (!call.connection) return { status: 'rejected', data: { message: 'Choose a GitHub connection for delivery.' } };
    const input = record(raw), number = numberOf(input.number);
    const text = [input.note, ...call.reply.flatMap(part => part.kind === 'text' ? [part.text] : [])]
      .filter(value => typeof value === 'string' && value.trim()).join('\n\n');
    if (!text) return { status: 'rejected', data: { message: 'The run produced no text to post.' } };
    const selected = await trackedClient(call, call.connection.connectionId, call.connection.accountId);
    return providerEffect(() => selected.comment(number, text, call.signal, call.operationId), uncertain);
  });
  context.services.provide(tool('connection'), {
    status: (_args, call) => accounts.accounts(call),
    connections: (_args, call) => accounts.connections(call),
    connect: async ([raw], call) => {
      const input = record(raw), config = { token: string(input.token, 'GitHub personal access token').trim(), repo: repoName(input.repository) };
      const selected = new GitHub(config);
      const [repository, user] = await Promise.all([selected.repository(call.signal), selected.identity(call.signal)]);
      return accounts.save(call, connectionKey(user, repository.id), input.displayName,
        { ...config, repo: repository.repository, repositoryId: repository.id, userId: user });
    },
    test: async ([id], call) => { await (await client(call, id)).repository(call.signal); return null; },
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
