import { parseVarinExtensionManifest } from '@varin/extension-contract';
import { defineHostExtension, provideTool } from '@varin/extension-sdk';
import source from '../varin.extension.json' with { type: 'json' };
import { connectionKey } from '../../../shared/bot-configuration.js';
import { objects } from '../../../shared/connected-http.js';
import { keyConnections } from '../../../shared/key-connections.js';
import { eventFile, providerTime } from '../../../shared/provider-network.js';
import { ScopedFolder, folderPath } from '../../../shared/scoped-folder.js';
import { record, service, string } from '../../../shared/host.js';
import { parseCredentials, type FeishuCredentials } from '../../../shared/feishu-api.js';
import { FeishuDrive } from './drive.js';

type Config = FeishuCredentials & { folder: string };
const manifest = parseVarinExtensionManifest(source);
const tool = (name: string) => service(manifest, name);

function tree(config: Config, api: FeishuDrive) {
  return new ScopedFolder(config.folder, async (parent, cursor, signal) => {
    const data = await api.driveChildren(parent, cursor, signal);
    return { items: objects(data.files).map(row => ({
      id: string(row.token, 'Feishu file token'), kind: string(row.type, 'Feishu file type'), name: string(row.name, 'Feishu file name'),
      url: typeof row.url === 'string' ? row.url : null, updatedAt: providerTime(row.modified_time) || null,
    })), nextCursor: data.has_more && typeof data.next_page_token === 'string' ? data.next_page_token : null };
  });
}

export default defineHostExtension(context => {
  const accounts = keyConnections<Config>(context);
  provideTool(context, tool('accounts'), (_input, call) => accounts.accounts(call));
  provideTool(context, tool('list'), async (raw, call) => {
    const input = record(raw), config = await accounts.resolve(call, input.connectionId);
    return tree(config, new FeishuDrive(config)).list(folderPath(input.path), typeof input.cursor === 'string' ? input.cursor : undefined, call.signal);
  });
  provideTool(context, tool('read'), async (raw, call) => {
    const input = record(raw), ref = record(input.ref), config = await accounts.resolve(call, input.connectionId), api = new FeishuDrive(config);
    const item = await tree(config, api).read({ path: folderPath(ref.path), id: string(ref.id, 'File token') }, call.signal);
    if (item.kind === 'doc' || item.kind === 'docx') return { ...item, text: await api.documentText(item.kind, item.id, call.signal) };
    if (item.kind !== 'file') throw new Error('Open this item using its original link. This connector reads Docs and uploaded files.');
    const content = await api.driveFile(item.id, call.signal);
    const stored = eventFile(item.id, item.name, content.mime, content.bytes, 'feishu-file');
    if (content.bytes.length) await call.output({ kind: 'media', media: { media_type: stored.mimeType, data_base64: stored.bytesBase64 } });
    return { ...item, text: null, mimeType: stored.mimeType, size: content.bytes.length };
  });
  context.services.provide(tool('connection'), {
    status: (_args, call) => accounts.accounts(call),
    connect: async ([raw], call) => {
      const input = record(raw), value = string(input.folder, 'Drive folder token').trim();
      const folder = value.match(/\/drive\/folder\/([a-zA-Z0-9_-]+)/)?.[1] ?? value;
      if (!/^[a-zA-Z0-9_-]+$/.test(folder)) throw new Error('Paste a Feishu or Lark Drive folder link or token.');
      const config = { ...parseCredentials(input), folder };
      await new FeishuDrive(config).driveChildren(config.folder, undefined, call.signal);
      return accounts.save(call, connectionKey(config.platform, config.appId, config.folder), input.displayName, config);
    },
    test: async ([id], call) => {
      const config = await accounts.resolve(call, id);
      await new FeishuDrive(config).driveChildren(config.folder, undefined, call.signal);
      return null;
    },
    disconnect: ([id], call) => accounts.disconnect(call, id),
    remove: ([id], call) => accounts.remove(call, id),
  });
});
