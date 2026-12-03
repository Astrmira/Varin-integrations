import type { VarinDeferredEffectPart, VarinToolEffectReport } from '@varin/extension-sdk';
import { fileBytes, mediaBytes, sendParts, type NativeReads } from '../../../shared/message-delivery.js';
import { splitMessageText } from '../../../shared/text-parts.js';
import { FeishuClient, messageNonce, type Destination } from './provider.js';

type Message = { type: 'text' | 'file' | 'image'; content: Record<string, unknown> };

function quotedBytes(character: string) {
  if (character === '"' || character === '\\') return 4;
  if (/[\b\t\n\f\r]/.test(character)) return 3;
  const code = character.codePointAt(0)!;
  if (code < 32 || (code >= 0xd800 && code <= 0xdfff)) return 7;
  return Buffer.byteLength(character);
}

async function* messages(parts: VarinDeferredEffectPart[], reads: NativeReads | undefined, client: FeishuClient, signal: AbortSignal): AsyncGenerator<Message> {
  const attached = new Set<string>();
  for (const part of parts) {
    if (part.kind === 'text') {
      // Reserve room in the API's 150 KB JSON request for metadata and routing fields.
      for (const text of splitMessageText(part.text, 149_000, quotedBytes)) yield { type: 'text', content: { text } };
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
  return sendParts(messages(parts, reads, client, signal), message => message,
    (message, index) => client.send(target, message.type, message.content, messageNonce(operationId, index), signal), signal);
}
