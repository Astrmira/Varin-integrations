import { parseVarinExtensionManifest, type VarinEventReceiveRequest } from '@varin/extension-contract';
import { defineHostExtension, eventReceiver, provideEffectTool, provideTool, type VarinToolEffectReport } from '@varin/extension-sdk';
import type { SearchObject } from 'imapflow';
import source from '../varin.extension.json' with { type: 'json' };
import { keyConnections } from '../../../shared/key-connections.js';
import { messagingTools } from '../../../shared/messaging-host.js';
import { eventFile } from '../../../shared/provider-network.js';
import { record, service, string } from '../../../shared/host.js';
import { configure, mailboxKey, type MailConfig } from './config.js';
import { ImapMailbox, messageRef } from './imap.js';
import { makeMail, transmit, verifySmtp } from './smtp.js';

const manifest = parseVarinExtensionManifest(source);

function filter(params: Record<string, unknown>): SearchObject {
  if (typeof params.messageId === 'string' && params.messageId) return { header: { 'Message-ID': params.messageId } };
  return { ...(typeof params.from === 'string' && { from: params.from }), ...(typeof params.subject === 'string' && { subject: params.subject }),
    ...(typeof params.text === 'string' && { text: params.text }), ...(typeof params.seen === 'boolean' && { seen: params.seen }),
    ...(typeof params.since === 'string' && { since: params.since }), ...(typeof params.before === 'string' && { before: params.before }) };
}

async function verify(config: MailConfig, signal: AbortSignal) {
  await new ImapMailbox(config).verify(signal).catch(() => { throw new Error('IMAP could not open the selected folder. Check the server, TLS mode, credentials and folder name.'); });
  if (config.smtp) await verifySmtp(config.smtp, signal);
}

export default defineHostExtension(context => {
  const accounts = keyConnections<MailConfig>(context);
  messagingTools(context, manifest, async (selected, target, parts, call, operation, reads): Promise<VarinToolEffectReport> => {
    const config = await accounts.resolve(call, selected.connectionId, selected.accountId);
    if (!config.smtp) return { status: 'rejected', data: { delivery: 'smtp_not_configured' } };
    try { return await transmit(config, await makeMail(config, target, parts, operation, call.signal, reads), call.signal); }
    catch (error) { return { status: 'rejected', data: { message: error instanceof Error ? error.message : 'Could not prepare the email.' } }; }
  });
  const tool = (name: string) => service(manifest, name);
  provideTool(context, tool('folders'), async (raw, call) => new ImapMailbox(await accounts.resolve(call, record(raw).connectionId)).folders(call.signal));
  provideTool(context, tool('search'), async (raw, call) => {
    const params = record(raw), config = await accounts.resolve(call, params.connectionId);
    return new ImapMailbox(config).search(typeof params.folder === 'string' ? params.folder : config.folder, filter(params),
      typeof params.limit === 'number' ? params.limit : 30, typeof params.beforeUid === 'number' ? params.beforeUid : undefined, call.signal);
  });
  provideTool(context, tool('read'), async (raw, call) => {
    const params = record(raw);
    return (await new ImapMailbox(await accounts.resolve(call, params.connectionId)).read(messageRef(params.ref), call.signal)).preview;
  });
  provideTool(context, tool('attachment'), async (raw, call) => {
    const params = record(raw);
    const { mail } = await new ImapMailbox(await accounts.resolve(call, params.connectionId)).read(messageRef(params.ref), call.signal);
    const index = Number(params.index), file = mail.attachments[index];
    if (!file) throw new Error('Select an attachment index returned by mail_read.');
    const asset = eventFile(String(index), file.filename, file.contentType, file.content, 'attachment-' + (index + 1));
    if (file.size) await call.output({ kind: 'media', media: { media_type: asset.mimeType, data_base64: asset.bytesBase64 } });
    return { filename: asset.filename, mimeType: asset.mimeType, size: file.size };
  });
  provideEffectTool(context, tool('flags'), async (raw, call): Promise<VarinToolEffectReport> => {
    const params = record(raw), config = await accounts.resolve(call, params.connectionId);
    const flags = await new ImapMailbox(config).setFlags(messageRef(params.ref), typeof params.seen === 'boolean' ? params.seen : undefined,
      typeof params.flagged === 'boolean' ? params.flagged : undefined, call.signal);
    return { status: 'applied', data: { flags } };
  });
  provideEffectTool(context, tool('draft'), async (raw, call): Promise<VarinToolEffectReport> => {
    const params = record(raw), config = await accounts.resolve(call, params.connectionId);
    const mail = await makeMail(config, params.target, [{ kind: 'text', text: string(params.text, 'Draft text') }], call.operationId, call.signal);
    const ref = await new ImapMailbox(config).saveDraft(mail.bytes, typeof params.folder === 'string' ? params.folder : undefined, call.signal);
    return { status: 'applied', data: { draft: ref, messageId: mail.messageId } };
  });
  context.services.provide(tool('connection'), {
    connections: (_args, call) => accounts.connections(call),
    status: (_args, call) => accounts.accounts(call),
    connect: async ([raw], call) => {
      const params = record(raw), config = configure(params);
      await verify(config, call.signal);
      return accounts.save(call, mailboxKey(config), params.displayName, config);
    },
    test: async ([id], call) => { await verify(await accounts.resolve(call, id), call.signal); return null; },
    disconnect: ([id], call) => accounts.disconnect(call, id),
    remove: ([id], call) => accounts.remove(call, id),
    receive: async ([raw], call) => {
      const params = raw as unknown as VarinEventReceiveRequest, owner = eventReceiver(call.capabilities);
      await owner.assertActive();
      const config = await accounts.resolve(call, params.connectionId, params.accountId);
      await new ImapMailbox(config).watch(params.connectionId, params.cursor, owner, call.signal);
      return null;
    },
  });
});
