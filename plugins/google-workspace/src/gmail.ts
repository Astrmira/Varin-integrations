import { setTimeout as delay } from 'node:timers/promises';
import type { VarinEventReceipt, VarinEventBatch, VarinIncomingEvent, VarinEventFile } from '@varin/extension-contract';
import { readJson, record, safeFilename, string } from '../../../shared/host.js';

// Polling is for personal inbox watches. The provider cursor advances only after Native accepts the page.
const normalInterval = 60_000;
const root = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailError extends Error {
  constructor(readonly status: number, readonly retryAfter?: number) { super(`Gmail request failed (HTTP ${status}).`); }
}

export class GmailClient {
  constructor(readonly token: string, readonly fetch: typeof globalThis.fetch = globalThis.fetch, readonly originalsLabel?: string) {}

  async request(path: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.fetch(`${root}${path}`, { headers: { Authorization: `Bearer ${this.token}` }, redirect: 'error', signal });
    if (!response.ok) {
      const wait = response.headers.get('retry-after');
      const retryAfter = wait === null ? undefined : /^\d+$/.test(wait) ? Number(wait) * 1_000 : Date.parse(wait) - Date.now();
      throw new GmailError(response.status, Number.isFinite(retryAfter) && retryAfter! > 0 ? retryAfter : undefined);
    }
    return readJson(response);
  }

  profile(signal: AbortSignal) { return this.request('/profile', signal); }

  async labelId(name: string, signal: AbortSignal): Promise<string> {
    const { labels } = await this.request('/labels', signal);
    const label = Array.isArray(labels) ? labels.map(record).find(item => item.name === name && item.type === 'user') : undefined;
    if (!label) throw new Error(`Gmail could not find the label “${name}” on this account.`);
    return string(label.id, 'Gmail label ID');
  }

  history(cursor: string, token: string | undefined, signal: AbortSignal) {
    const query = new URLSearchParams({ startHistoryId: cursor, historyTypes: 'messageAdded', labelId: 'INBOX' });
    if (token) query.set('pageToken', token);
    return this.request(`/history?${query}`, signal);
  }

  async message(id: string, signal: AbortSignal): Promise<VarinIncomingEvent> {
    const query = new URLSearchParams({ format: 'metadata' });
    for (const field of ['From', 'Subject', 'Message-ID', 'Date']) query.append('metadataHeaders', field);
    const messagePath = `/messages/${encodeURIComponent(id)}`;
    const body = await this.request(`${messagePath}?${query}`, signal);
    const headers = record(body.payload).headers;
    const value = (name: string) => {
      const header = Array.isArray(headers) ? headers.map(record).find(item => typeof item.name === 'string' && item.name.toLowerCase() === name.toLowerCase()) : undefined;
      return typeof header?.value === 'string' ? header.value : '';
    };
    const from = value('From'), sender = (from.match(/<([^<>]+)>\s*$/)?.[1] ?? from).trim().toLowerCase();
    const subject = value('Subject');
    const occurredAtMs = Number(body.internalDate);
    if (!Number.isSafeInteger(occurredAtMs) || occurredAtMs <= 0) throw new Error('Gmail did not report the original message time.');
    const threadId = string(body.threadId, 'Gmail thread ID');
    const originals = this.originalsLabel && Array.isArray(body.labelIds) && body.labelIds.includes(this.originalsLabel)
      ? await this.#originals(messagePath, signal).catch(error => {
        if (error instanceof GmailError && error.status === 404) return { files: [], missing: ['original attachments'] };
        throw error;
      }) : { files: [], missing: [] };
    const summary = [`Gmail inbox: ${subject || '(no subject)'}`, `From: ${from}`, `Gmail thread: ${threadId}`];
    if (originals.missing.length) summary.push(`Gmail no longer has: ${originals.missing.join(', ')}`);
    return { eventId: id, objectId: threadId, ...(sender ? { senderId: sender } : {}), occurredAtMs,
      attributes: { event: 'mail_received', label: 'INBOX', threadId, ...(sender && { sender }) },
      content: { data: { gmailMessageId: id, gmailThreadId: threadId, from, subject, messageHeaderId: value('Message-ID') },
        parts: [{ kind: 'text', text: summary.join('\n') }] }, ...(originals.files.length ? { files: originals.files } : {}) };
  }

  async #originals(path: string, signal: AbortSignal) {
    const message = await this.request(`${path}?format=full`, signal);
    const files: VarinEventFile[] = [];
    const missing: string[] = [];
    const pending = [record(message.payload)];
    while (pending.length) {
      const part = pending.pop()!;
      if (Array.isArray(part.parts)) pending.push(...part.parts.map(record).reverse());
      if (typeof part.filename !== 'string' || !part.filename.trim()) continue;
      const body = record(part.body);
      const filename = safeFilename(part.filename, 'gmail-attachment');
      const attachment = typeof body.attachmentId === 'string' && body.attachmentId
        ? await this.request(`${path}/attachments/${encodeURIComponent(body.attachmentId)}`, signal).catch(error => {
          if (error instanceof GmailError && error.status === 404) return null;
          throw error;
        }) : body;
      if (!attachment) { missing.push(filename); continue; }
      const data = typeof attachment.data === 'string' ? attachment.data : attachment.size === 0 ? '' : undefined;
      if (data === undefined) throw new Error('Gmail did not return the selected original file.');
      const mime = typeof part.mimeType === 'string' && /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(part.mimeType)
        ? part.mimeType : 'application/octet-stream';
      const bytes = Buffer.from(data, 'base64url');
      if (typeof attachment.size === 'number' && bytes.byteLength !== attachment.size) throw new Error('Gmail returned an incomplete original file.');
      files.push({ fileId: `part:${typeof part.partId === 'string' ? part.partId : files.length}`,
        filename, mimeType: mime, bytesBase64: bytes.toString('base64') });
    }
    return { files, missing };
  }
}

type Receiver = { submit(batch: VarinEventBatch): Promise<VarinEventReceipt> };

function addedMessages(page: Record<string, unknown>): string[] {
  const records = Array.isArray(page.history) ? page.history.map(record) : [];
  return [...new Set(records.flatMap(entry => (Array.isArray(entry.messagesAdded) ? entry.messagesAdded.map(item =>
    string(record(record(item).message).id, 'Gmail message ID')) : [])))];
}

export async function syncInbox(gmail: GmailClient, receiver: Receiver, cursor: string | null, signal: AbortSignal, reportReady = false): Promise<string> {
  const baseline = async () => {
    const current = string((await gmail.profile(signal)).historyId, 'Gmail history ID');
    const fromMs = Date.now();
    const committed = await receiver.submit({ expectedCursor: cursor, nextCursor: current, coverage: { kind: 'from', fromMs }, events: [] });
    return string(committed.cursor, 'Committed Gmail cursor');
  };
  if (!cursor) return baseline();
  let pageToken: string | undefined;
  let committed: string = cursor;
  do {
    const page = await gmail.history(cursor, pageToken, signal).catch(error => {
      if (error instanceof GmailError && error.status === 404) return null;
      throw error;
    });
    // An expired provider history ID is a real coverage gap. Surface it in Varin's existing watch status.
    if (!page) return baseline();
    const events: VarinIncomingEvent[] = [];
    for (const id of addedMessages(page)) {
      const event = await gmail.message(id, signal).catch(error => {
        if (error instanceof GmailError && error.status === 404) return null; // Already deleted at the provider.
        throw error;
      });
      if (event) events.push(event);
    }
    pageToken = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : undefined;
    const next = pageToken ? cursor : string(page.historyId, 'Gmail history ID');
    if (events.length || next !== committed || reportReady && !pageToken) {
      const receipt = await receiver.submit({ expectedCursor: committed, nextCursor: next, events });
      committed = string(receipt.cursor, 'Committed Gmail cursor');
      reportReady = false;
    }
  } while (pageToken);
  return committed;
}

export async function watchInbox(initialCursor: string | null, request: () => Promise<GmailClient>, receiver: Receiver, signal: AbortSignal) {
  let cursor = initialCursor;
  let online = false;
  while (!signal.aborted) {
    let interval = normalInterval;
    try { cursor = await syncInbox(await request(), receiver, cursor, signal, !online); online = true; }
    catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof GmailError) || error.status !== 429 && error.status < 500) throw error;
      interval = error.retryAfter ?? normalInterval;
    }
    try { await delay(interval, undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  }
}
