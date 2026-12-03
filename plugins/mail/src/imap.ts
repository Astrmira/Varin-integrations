import { ImapFlow, type FetchMessageObject, type MailboxObject, type SearchObject } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import { convert } from 'html-to-text';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { EventSink } from '../../../shared/enterprise-host.js';
import { eventFile } from '../../../shared/provider-network.js';
import { record, string } from '../../../shared/host.js';
import type { Endpoint, MailConfig } from './config.js';

export type MessageRef = { folder: string; uidValidity: string; uid: number };
type Cursor = { version: string; uid: number };
const mimeOptions = { skipHtmlToText: true, skipTextToHtml: true, keepCidLinks: true };
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const addressList = (value: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(value) ? value : value ? [value] : []).flatMap(item => item.value).flatMap(item => item.group ?? [item])
    .flatMap(item => item.address ? [{ address: item.address, name: item.name }] : []);

function asMailbox(box: false | MailboxObject): MailboxObject {
  if (!box || !box.uidValidity) throw new Error('The IMAP server did not identify this mailbox generation.');
  return box;
}

export function messageRef(value: unknown): MessageRef {
  const input = record(value), uid = Number(input.uid);
  const uidValidity = string(input.uidValidity, 'Mailbox generation');
  if (!Number.isInteger(uid) || uid < 1 || uid > 0xffffffff || !/^\d+$/.test(uidValidity)) throw new Error('Use a message reference returned by this mailbox.');
  return { folder: string(input.folder, 'Mail folder'), uidValidity, uid };
}

async function withImap<T>(endpoint: Endpoint, signal: AbortSignal, run: (client: ImapFlow) => Promise<T>) {
  signal.throwIfAborted();
  const client = new ImapFlow({ host: endpoint.host, port: endpoint.port, secure: endpoint.secure, doSTARTTLS: !endpoint.secure,
    auth: { user: endpoint.user, pass: endpoint.password }, logger: false, autoIdleDelay: 1000 });
  const close = () => client.close();
  client.on('error', close);
  signal.addEventListener('abort', close, { once: true });
  try {
    await client.connect();
    return await run(client);
  } finally {
    signal.removeEventListener('abort', close);
    client.close();
  }
}

const fetchSpec = { source: true, internalDate: true, flags: true } as const;

export async function parsedMail(message: FetchMessageObject) {
  if (!message.source) throw new Error('The IMAP server did not return the original message.');
  const parsed = await simpleParser(message.source, mimeOptions);
  if (!parsed.text?.trim() && parsed.html) {
    parsed.text = convert(parsed.html, { selectors: [{ selector: 'img', format: 'skip' }] });
  }
  return parsed;
}

const codes = (value: string | string[] | undefined) => (Array.isArray(value) ? value : value?.split(/\s+/) ?? [])
  .filter(item => /^<[^<>\s]+>$/.test(item));

export async function mailView(config: MailConfig, ref: MessageRef, message: FetchMessageObject) {
  const mail = await parsedMail(message);
  const sender = addressList(mail.from), reply = addressList(mail.replyTo);
  const messageId = codes(mail.messageId)[0], inReplyTo = codes(mail.inReplyTo)[0], references = codes(mail.references);
  const target = { replyTo: ref };
  return {
    mail, ref, sender, messageId, threadId: references[0] ?? inReplyTo ?? messageId, references: [...new Set([...references, ...(!references.length && inReplyTo ? [inReplyTo] : []), ...(messageId ? [messageId] : [])])],
    recipients: reply.length ? reply : sender,
    preview: { ref, replyTarget: target, subject: mail.subject ?? '', from: sender, to: addressList(mail.to),
      receivedAt: typeof message.internalDate === 'object' ? message.internalDate.toISOString() : message.internalDate ?? null,
      messageId: messageId ?? null, text: mail.text ?? '', flags: [...(message.flags ?? [])],
      attachments: mail.attachments.map((item, index) => ({ index, filename: item.filename ?? 'attachment', contentType: item.contentType, size: item.size })) },
    connectionAddress: config.from,
  };
}

export class ImapMailbox {
  constructor(readonly config: MailConfig) {}

  async folders(signal: AbortSignal) {
    return withImap(this.config.imap, signal, async client => (await client.list()).map(row =>
      ({ folder: row.path, role: row.specialUse ?? null, selectable: !row.flags.has('\\Noselect') })));
  }

  async verify(signal: AbortSignal) {
    await withImap(this.config.imap, signal, async client => { asMailbox(await client.mailboxOpen(this.config.folder, { readOnly: true })); });
  }

  async search(folder: string, query: SearchObject, limit: number, beforeUid: number | undefined, signal: AbortSignal) {
    return withImap(this.config.imap, signal, async client => {
      const box = asMailbox(await client.mailboxOpen(folder, { readOnly: true }));
      const matches = await client.search(query, { uid: true });
      const uids = (matches || []).filter(uid => beforeUid === undefined || uid < beforeUid).sort((a, b) => b - a);
      const selected = uids.slice(0, limit);
      const results = [];
      if (selected.length) for await (const message of client.fetch(selected, { envelope: true, internalDate: true, flags: true }, { uid: true })) {
        results.push({ ref: { folder: box.path, uidValidity: box.uidValidity.toString(), uid: message.uid }, subject: message.envelope?.subject ?? '',
          from: (message.envelope?.from ?? []).map(item => ({ name: item.name ?? '', address: item.address ?? '' })), flags: [...(message.flags ?? [])],
          receivedAt: typeof message.internalDate === 'object' ? message.internalDate.toISOString() : message.internalDate ?? null });
      }
      results.sort((a, b) => b.ref.uid - a.ref.uid);
      return { messages: results, nextBeforeUid: uids.length > selected.length ? selected.at(-1) ?? null : null };
    });
  }

  async read(ref: MessageRef, signal: AbortSignal) {
    return withImap(this.config.imap, signal, async client => {
      const box = asMailbox(await client.mailboxOpen(ref.folder, { readOnly: true }));
      if (box.uidValidity.toString() !== ref.uidValidity) throw new Error('This mailbox was rebuilt. Search again to obtain its current message references.');
      const original = await client.fetchOne(ref.uid, fetchSpec, { uid: true });
      if (!original) throw new Error('The message was moved or removed. Search for its current folder.');
      return mailView(this.config, ref, original);
    });
  }

  async setFlags(ref: MessageRef, seen: boolean | undefined, flagged: boolean | undefined, signal: AbortSignal) {
    return withImap(this.config.imap, signal, async client => {
      const box = asMailbox(await client.mailboxOpen(ref.folder));
      if (box.uidValidity.toString() !== ref.uidValidity) throw new Error('This mailbox was rebuilt. Search again before changing flags.');
      const value = await client.fetchOne(ref.uid, { flags: true }, { uid: true });
      if (!value) throw new Error('The message was moved or removed.');
      const flags = [['\\Seen', seen], ['\\Flagged', flagged]] as const;
      // Touch only the requested flags, so changes from another mail client survive.
      const add = flags.filter(([, set]) => set === true).map(([flag]) => flag);
      const remove = flags.filter(([, set]) => set === false).map(([flag]) => flag);
      if (add.length) await client.messageFlagsAdd(ref.uid, add, { uid: true });
      if (remove.length) await client.messageFlagsRemove(ref.uid, remove, { uid: true });
      const updated = await client.fetchOne(ref.uid, { flags: true }, { uid: true });
      if (!updated) throw new Error('The server did not confirm the updated flags.');
      return [...(updated.flags ?? [])];
    });
  }

  async saveDraft(source: Buffer, folder: string | undefined, signal: AbortSignal) {
    return withImap(this.config.imap, signal, async client => {
      const selected = folder || (await client.list()).find(item => item.specialUse === '\\Drafts')?.path;
      if (!selected) throw new Error('Select a Drafts folder from mail_folders.');
      const receipt = await client.append(selected, source, ['\\Draft', '\\Seen']);
      if (!receipt) throw new Error('The IMAP server did not confirm the draft.');
      return { folder: selected, ...(receipt.uid && receipt.uidValidity && { uid: receipt.uid, uidValidity: receipt.uidValidity.toString() }) };
    });
  }

  async watch(connectionId: string, initial: string | null, owner: EventSink, signal: AbortSignal) {
    return withImap(this.config.imap, signal, async client => {
      let wake = new AbortController();
      client.on('exists', () => wake.abort());
      const box = asMailbox(await client.mailboxOpen(this.config.folder, { readOnly: true }));
      const version = box.uidValidity.toString();
      const initialCut = initial ? JSON.parse(initial) as Cursor : undefined;
      let cursor = initial, uid = initialCut?.uid ?? 0;
      const submit = async (after: number, events: VarinIncomingEvent[], from?: number) => {
        const receipt = await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify({ version, uid: after }), events,
          ...(from !== undefined && { coverage: { kind: 'from' as const, fromMs: from } }) });
        cursor = receipt.cursor;
        uid = after;
      };
      if (initialCut?.version !== version) {
        if (!box.uidNext) throw new Error('The IMAP server did not report the next UID for this folder.');
        await submit(box.uidNext - 1, [], Date.now());
      } else await submit(uid, []);
      while (!signal.aborted && client.usable) {
        wake = new AbortController();
        // A UID range ending in * can include an older UID when its lower bound is past the last message.
        const result = await client.search({ uid: (uid + 1) + ':*' }, { uid: true });
        const pending = (result || []).filter(id => id > uid).sort((a, b) => a - b);
        for (const next of pending) {
          signal.throwIfAborted();
          const found = await client.fetchOne(next, fetchSpec, { uid: true });
          const ref = { folder: box.path, uidValidity: version, uid: next };
          const event = found ? await this.#event(connectionId, ref, found) : undefined;
          await submit(next, event ? [event] : []);
        }
        if (!client.usable) break;
        await once(client, 'close', { signal: AbortSignal.any([signal, wake.signal, AbortSignal.timeout(60_000)]) })
          .catch(error => { if (!(error instanceof Error) || error.name !== 'AbortError') throw error; });
      }
      if (!signal.aborted) throw new Error('The IMAP connection closed. Varin will resume from the saved UID.');
    });
  }

  async #event(connectionId: string, ref: MessageRef, message: FetchMessageObject): Promise<VarinIncomingEvent> {
    const { mail, sender, threadId, messageId, preview } = await mailView(this.config, ref, message);
    const senderId = sender[0]?.address?.toLowerCase();
    const eventId = digest(JSON.stringify(ref)), objectId = threadId ? digest(threadId) : eventId;
    const received = new Date(message.internalDate ?? 0).getTime();
    const attributes = { folder: ref.folder, ...(senderId && { senderId }) };
    return { eventId, objectId, ...(senderId && { senderId }), occurredAtMs: Number.isFinite(received) ? received : 0, attributes,
      content: { data: { ...attributes, connectionId, messageId: messageId ?? null, ref, replyTarget: preview.replyTarget, subject: preview.subject },
        parts: [{ kind: 'text', text: [preview.subject, preview.text].filter(Boolean).join('\n\n') || '(no message text)' }] },
      ...(mail.attachments.length && { files: mail.attachments.map((file, index) =>
        eventFile(eventId + ':' + index, file.filename, file.contentType, file.content, 'attachment-' + (index + 1))) }),
    };
  }
}
