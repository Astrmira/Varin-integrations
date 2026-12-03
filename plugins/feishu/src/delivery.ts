import type { VarinDeferredAttachmentPage, VarinDeferredEffectPart, VarinDeferredMediaChunk, VarinToolEffectReport } from '@varin/extension-sdk';
import type { JsonObject } from '@varin/extension-contract';
import { FeishuClient, FeishuError, messageNonce, type Destination } from './provider.js';

type NativeReads = {
  readAttachment(ref: string, offset?: number): Promise<VarinDeferredAttachmentPage>;
  readMedia(ref: string, chunkIndex: number): Promise<VarinDeferredMediaChunk>;
};
type Message = { type: 'text' | 'file' | 'image'; content: Record<string, unknown> };

function* splitText(text: string) {
  // The 150 KB API limit applies to the serialized request, including the nested JSON string.
  // Keep room for the message fields and variable routing identifiers.
  const limit = 149_000;
  let current = '', size = 0;
  for (const character of text) {
    const bytes = Buffer.byteLength(JSON.stringify(JSON.stringify(character).slice(1, -1))) - 2;
    if (size + bytes > limit && current) { yield current; current = ''; size = 0; }
    current += character;
    size += bytes;
  }
  if (current) yield current;
}

async function fileBytes(ref: string, reads: NativeReads, signal: AbortSignal) {
  const bytes: Buffer[] = [];
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const page = await reads.readAttachment(ref, offset);
    bytes.push(Buffer.from(page.bytesBase64, 'base64'));
    if (page.eof) return Buffer.concat(bytes);
    if (page.nextOffset <= offset) throw new Error('Varin could not finish reading the original attachment.');
    offset = page.nextOffset;
  }
}

async function mediaBytes(ref: string, reads: NativeReads, signal: AbortSignal) {
  const bytes: Buffer[] = [];
  let index = 0, count: number;
  do {
    signal.throwIfAborted();
    const page = await reads.readMedia(ref, index++);
    count = page.chunkCount;
    bytes.push(Buffer.from(page.bytesBase64, 'base64'));
  } while (index < count);
  return Buffer.concat(bytes);
}

async function* messages(parts: VarinDeferredEffectPart[], reads: NativeReads | undefined, client: FeishuClient, signal: AbortSignal): AsyncGenerator<Message> {
  const attached = new Set<string>();
  for (const part of parts) {
    if (part.kind === 'text') {
      for (const text of splitText(part.text)) yield { type: 'text', content: { text } };
    } else if (reads && part.kind === 'attachment') {
      const { ref, filename } = part.attachment;
      if (attached.has(ref)) continue;
      attached.add(ref);
      const key = await client.upload(await fileBytes(ref, reads, signal), filename, 'file', signal);
      yield { type: 'file', content: { file_key: key } };
    } else if (reads && part.kind === 'media') {
      const { ref, mimeType } = part.media;
      if (attached.has(ref)) continue;
      attached.add(ref);
      const bytes = await mediaBytes(ref, reads, signal);
      const subtype = mimeType.split('/')[1] ?? 'bin';
      const kind = /^image\/(png|jpeg|gif|webp)$/i.test(mimeType) && bytes.byteLength <= 10_000_000 ? 'image' : 'file';
      const key = await client.upload(bytes, `varin-media.${subtype.replace(/[^a-z0-9]/gi, '') || 'bin'}`, kind, signal);
      yield { type: kind, content: kind === 'image' ? { image_key: key } : { file_key: key } };
    }
  }
}

export async function deliver(client: FeishuClient, target: Destination, parts: VarinDeferredEffectPart[], operationId: string,
  signal: AbortSignal, reads?: NativeReads): Promise<VarinToolEffectReport> {
  const messageIds: string[] = [];
  let sending = false;
  try {
    await client.prepare(signal);
    for await (const message of messages(parts, reads, client, signal)) {
      signal.throwIfAborted();
      sending = true;
      const id = await client.send(target, message.type, message.content, messageNonce(operationId, messageIds.length), signal);
      messageIds.push(id);
      sending = false;
    }
    if (messageIds.length) return { status: 'applied', data: { messageIds, delivery: 'provider_accepted' } };
    return { status: 'rejected', data: { messageIds, delivery: 'no_content' } };
  } catch (error) {
    const uncertain = sending && !(error instanceof FeishuError && error.rejected);
    const data: JsonObject = { messageIds, delivery: uncertain ? 'outcome_unknown' : 'rejected', confirmedParts: messageIds.length };
    if (error instanceof FeishuError) {
      data.httpStatus = error.status;
      if (error.code !== undefined) data.providerCode = error.code;
    }
    // Preserve both a confirmed prefix and uncertainty about the next message.
    return { status: messageIds.length ? 'partial' : uncertain ? 'unknown' : 'rejected', data };
  }
}
