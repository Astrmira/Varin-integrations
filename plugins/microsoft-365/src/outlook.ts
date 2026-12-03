import type { VarinDeferredEffectPart, VarinIncomingEvent, VarinToolEffectReport } from '@varin/extension-sdk';
import { messageParts, type NativeReads } from '../../../shared/message-delivery.js';
import { record, string } from '../../../shared/host.js';
import { attachmentUrl, eventFile, fields, providerTime } from '../../../shared/provider-network.js';
import { encode, Graph, GraphError, rows } from './graph.js';
import { dispatchPreparationCause } from '../../../shared/provider-error.js';

const attachmentsType = '#microsoft.graph.fileAttachment';
const recipients = (input: unknown) => {
  if (!Array.isArray(input) || !input.length) throw new Error('Select email recipients.');
  return input.map(value => {
    const address = string(value, 'Recipient').trim();
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+$/.test(address)) throw new Error('Use a single address per recipient.');
    return { emailAddress: { address } };
  });
};
const summary = (item: Record<string, unknown>) => {
  const sender = fields(fields(item.from ?? item.sender).emailAddress);
  const body = fields(item.body);
  return { id: string(item.id, 'Outlook item ID'), conversationId: typeof item.conversationId === 'string' ? item.conversationId : null,
    internetMessageId: typeof item.internetMessageId === 'string' ? item.internetMessageId : null,
    folder: typeof item.parentFolderId === 'string' ? item.parentFolderId : null,
    subject: typeof item.subject === 'string' ? item.subject : '',
    sender: typeof sender.address === 'string' ? sender.address : null, receivedAt: typeof item.receivedDateTime === 'string' ? item.receivedDateTime : null,
    text: typeof body.content === 'string' && body.contentType === 'text' ? body.content : typeof item.bodyPreview === 'string' ? item.bodyPreview : '',
    isDraft: item.isDraft === true, read: item.isRead === true, hasAttachments: item.hasAttachments === true };
};
function draftRequest(raw: unknown, text: string) {
  const target = record(raw);
  return typeof target.replyTo === 'string' ? { path: '/me/messages/' + encode(target.replyTo) + '/createReply', body: { comment: text } }
    : { path: '/me/messages', body: { subject: string(target.subject, 'Subject'), toRecipients: recipients(target.to),
      body: { contentType: 'Text', content: text } } };
}

export class Outlook extends Graph {
  async folders(signal: AbortSignal) {
    const result = [];
    const pending = ['/me/mailFolders?$select=id,displayName,parentFolderId,childFolderCount'];
    for (const path of pending) for await (const page of this.pages(path, signal)) {
      for (const row of page) {
        const id = string(row.id, 'Folder ID');
        result.push({ id, name: string(row.displayName, 'Folder name'), parent: typeof row.parentFolderId === 'string' ? row.parentFolderId : null });
        if (typeof row.childFolderCount === 'number' && row.childFolderCount > 0)
          pending.push('/me/mailFolders/' + encode(id) + '/childFolders?$select=id,displayName,parentFolderId,childFolderCount');
      }
    }
    return result;
  }

  async search(input: Record<string, unknown>, signal: AbortSignal) {
    const query = new URLSearchParams({ '$top': String(input.limit ?? 30),
      '$select': 'id,conversationId,internetMessageId,subject,from,receivedDateTime,parentFolderId,hasAttachments,isRead,isDraft,bodyPreview' });
    if (typeof input.query === 'string') query.set('$search', '"' + input.query.replaceAll('"', '\\"') + '"');
    const mailbox = typeof input.folder === 'string' ? '/me/mailFolders/' + encode(input.folder) : '/me';
    const page = await this.get(mailbox + '/messages?' + query, signal);
    return rows(page.value).map(summary);
  }

  async metadata(id: string, signal: AbortSignal) {
    const items = [];
    for await (const page of this.pages('/me/messages/' + encode(id) + '/attachments?$select=id,name,contentType,size,isInline', signal))
      for (const row of page) items.push({ id: string(row.id, 'Attachment ID'), name: typeof row.name === 'string' ? row.name : 'attachment',
        mimeType: typeof row.contentType === 'string' ? row.contentType : 'application/octet-stream', size: Number(row.size) || 0, inline: row.isInline === true,
        type: typeof row['@odata.type'] === 'string' ? row['@odata.type'] : '' });
    return items;
  }

  async read(id: string, signal: AbortSignal) {
    const item = summary(await this.get('/me/messages/' + encode(id), signal));
    return { ...item, replyTarget: { replyTo: item.id }, attachments: await this.metadata(id, signal) };
  }

  async attachment(id: string, attachmentId: string, name: string, signal: AbortSignal) {
    const path = '/me/messages/' + encode(id) + '/attachments/' + encode(attachmentId);
    const response = await this.request(path + '/$value', 'GET', signal);
    const mime = response.headers.get('content-type');
    return eventFile(attachmentId, name, mime, Buffer.from(await response.arrayBuffer()), 'outlook-attachment');
  }

  async mailEvent(raw: Record<string, unknown>, connectionId: string, baseline: number | undefined, signal: AbortSignal): Promise<VarinIncomingEvent | undefined> {
    if (raw['@removed']) return;
    const id = string(raw.id, 'Outlook item ID');
    if (baseline !== undefined && providerTime(raw.receivedDateTime) < baseline) return;
    let item;
    try { item = await this.read(id, signal); }
    catch (error) { if (error instanceof GraphError && error.status === 404) return; throw error; }
    const senderId = item.sender?.toLowerCase();
    const attributes = { folder: 'inbox', ...(senderId && { senderId }) };
    const files = [];
    for (const file of item.attachments.filter(row => row.type === attachmentsType || row.type === '#microsoft.graph.itemAttachment')) {
      try { files.push(await this.attachment(id, file.id, file.name, signal)); }
      catch (error) {
        if (!(error instanceof GraphError) || error.status !== 404) throw error;
      }
    }
    return { eventId: id, objectId: item.conversationId ?? id, occurredAtMs: providerTime(item.receivedAt), ...(senderId && { senderId }), attributes,
      content: { data: { ...attributes, connectionId, id, internetMessageId: item.internetMessageId, replyTarget: item.replyTarget, subject: item.subject },
        parts: [{ kind: 'text', text: [item.subject, item.text].filter(Boolean).join('\n\n') || '(no message text)' }] }, ...(files.length && { files }) };
  }

  async draft(raw: unknown, text: string, signal: AbortSignal) {
    const { path, body } = draftRequest(raw, text);
    const result = await this.post(path, body, signal);
    return string(result.id, 'Outlook draft ID');
  }

  async addFile(draft: string, file: { bytes: Buffer; filename: string; mimeType: string }, signal: AbortSignal) {
    const endpoint = '/me/messages/' + encode(draft) + '/attachments', size = file.bytes.length;
    if (size < 3 * 1024 * 1024) {
      await this.post(endpoint, { '@odata.type': attachmentsType, name: file.filename, contentType: file.mimeType,
        contentBytes: file.bytes.toString('base64') }, signal);
      return;
    }
    const session = await this.post(endpoint + '/createUploadSession', { AttachmentItem: {
      attachmentType: 'file', name: file.filename, contentType: file.mimeType, size,
    } }, signal);
    const url = attachmentUrl(session.uploadUrl, 'Microsoft Graph', ['outlook.office.com', 'outlook.office365.com']);
    const chunkSize = 10 * 320 * 1024;
    for (let start = 0; start < size; start += chunkSize) {
      const end = Math.min(size, start + chunkSize);
      const response = await this.fetcher(url, { signal, method: 'PUT', redirect: 'error', body: new Uint8Array(file.bytes.subarray(start, end)),
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(end - start),
          'Content-Range': 'bytes ' + start + '-' + (end - 1) + '/' + size } });
      await response.body?.cancel();
      if (end === size && response.status === 201) return;
      if (response.status !== 200) throw new GraphError(response.status);
    }
    throw new Error('Microsoft Graph did not confirm the complete attachment.');
  }

  async deliver(raw: unknown, parts: VarinDeferredEffectPart[], signal: AbortSignal, reads?: NativeReads): Promise<VarinToolEffectReport> {
    let draftId: string | undefined, drafting = false, sending = false;
    try {
      const chunks: string[] = [], files = [];
      for await (const part of messageParts(parts, Infinity, signal, reads)) {
        if ('text' in part) chunks.push(part.text);
        else files.push(part);
      }
      if (!chunks.length && !files.length) return { status: 'rejected', data: { delivery: 'no_content' } };
      const { path, body } = draftRequest(raw, chunks.join('\n\n'));
      signal.throwIfAborted();
      drafting = true;
      draftId = string((await this.post(path, body, signal)).id, 'Outlook draft ID');
      for (const file of files) await this.addFile(draftId, file, signal);
      signal.throwIfAborted();
      sending = true;
      const response = await this.request('/me/messages/' + encode(draftId) + '/send', 'POST', signal);
      if (response.status !== 202) throw new Error('Microsoft Graph did not confirm submission.');
      return { status: 'applied', data: { delivery: 'request_accepted', messageId: draftId } };
    } catch (error) {
      const definitive = dispatchPreparationCause(error) !== undefined || error instanceof GraphError && error.rejected;
      if (sending && !definitive) return { status: 'unknown', data: { delivery: 'outcome_unknown', messageId: draftId!,
        message: 'Read this message by ID to check whether Outlook moved it from Drafts to Sent Items before sending again.' } };
      if (draftId) return { status: 'partial', data: { delivery: 'draft_saved', messageId: draftId,
        message: error instanceof GraphError ? error.message : 'Outlook saved the draft. Check it before submitting the message.' } };
      const uncertain = drafting && !definitive;
      return { status: uncertain ? 'unknown' : 'rejected', data: { delivery: uncertain ? 'draft_outcome_unknown' : 'rejected',
        message: uncertain ? 'Check Drafts for the prepared message before retrying.' : error instanceof Error ? error.message : 'Could not prepare the message.' } };
    }
  }
}
