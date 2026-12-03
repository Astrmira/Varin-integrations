import type { JsonObject } from '@varin/extension-contract';
import type { VarinDeferredAttachmentPage, VarinDeferredEffectPart, VarinDeferredMediaChunk, VarinToolEffectReport } from '@varin/extension-sdk';

export type NativeReads = {
  readAttachment(ref: string, offset?: number): Promise<VarinDeferredAttachmentPage>;
  readMedia(ref: string, chunkIndex: number): Promise<VarinDeferredMediaChunk>;
};

export async function fileBytes(ref: string, reads: NativeReads, signal: AbortSignal) {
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

export async function mediaBytes(ref: string, reads: NativeReads, signal: AbortSignal) {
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

export type Message = { text: string } | { bytes: Buffer; filename: string; mimeType: string };

export async function* messageParts(parts: readonly VarinDeferredEffectPart[], limit: number, signal: AbortSignal, reads?: NativeReads,
  measure: (character: string) => number = character => character.length): AsyncGenerator<Message> {
  const attached = new Set<string>();
  for (const part of parts) {
    if (part.kind === 'text') {
      let text = '', size = 0;
      for (const character of part.text) {
        const width = measure(character);
        if (size + width > limit) { yield { text }; text = ''; size = 0; }
        text += character;
        size += width;
      }
      if (text) yield { text };
    } else if (reads && part.kind === 'attachment' && !attached.has(part.attachment.ref)) {
      const { ref, filename, mimeType } = part.attachment;
      attached.add(ref);
      yield { bytes: await fileBytes(ref, reads, signal), filename, mimeType };
    } else if (reads && part.kind === 'media' && !attached.has(part.media.ref)) {
      const { ref, mimeType } = part.media;
      attached.add(ref);
      const ext = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'bin';
      yield { bytes: await mediaBytes(ref, reads, signal), filename: `varin-media.${ext}`, mimeType };
    }
  }
}

export class ProviderFailure extends Error {
  constructor(message: string, readonly status: number, readonly code?: number | string,
    readonly rejected = status >= 400 && status < 500, readonly retryAfter?: number) { super(message); }
}

export async function sendParts<T>(parts: AsyncIterable<Message>, prepare: (part: Message) => Promise<T>,
  send: (part: T, index: number) => Promise<string>, signal: AbortSignal): Promise<VarinToolEffectReport> {
  const messageIds: string[] = [];
  let sending = false;
  try {
    for await (const part of parts) {
      const ready = await prepare(part);
      signal.throwIfAborted();
      sending = true;
      messageIds.push(await send(ready, messageIds.length));
      sending = false;
    }
    return messageIds.length ? { status: 'applied', data: { delivery: 'provider_accepted', messageIds } }
      : { status: 'rejected', data: { delivery: 'no_content' } };
  } catch (error) {
    const failure = error instanceof ProviderFailure ? error : undefined;
    const uncertain = sending && !failure?.rejected;
    const data: JsonObject = { delivery: uncertain ? 'outcome_unknown' : 'rejected', messageIds, confirmedParts: messageIds.length };
    if (failure) {
      data.message = failure.message;
      data.httpStatus = failure.status;
      if (failure.code !== undefined) data.providerCode = failure.code;
    }
    return { status: messageIds.length ? 'partial' : uncertain ? 'unknown' : 'rejected', data };
  }
}
