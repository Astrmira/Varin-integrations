import { parseVarinExtensionManifest, type JsonValue } from '@varin/extension-contract';
import { defineHostExtension, provideEffectTool, provideTool, type VarinToolEffectReport } from '@varin/extension-sdk';
import manifestSource from '../varin.extension.json' with { type: 'json' };
import { record, service, string } from '../../../shared/host.js';

const manifest = parseVarinExtensionManifest(manifestSource);
export function noteLink(input: Record<string, unknown>) {
  const vault = string(input.vault, 'Obsidian vault name').trim();
  const path = string(input.path, 'Note path').replaceAll('\\', '/');
  if (!path.toLowerCase().endsWith('.md') || path.split('/').some(part => !part || part === '..' || part === '.') || /[:\0]/.test(path))
    throw new Error('Use a Markdown file path relative to the active vault workspace.');
  return { path, url: 'obsidian://open?vault=' + encodeURIComponent(vault) + '&file=' + encodeURIComponent(path) };
}

export default defineHostExtension(context => {
  provideTool(context, service(manifest, 'read'), async (raw, call) => {
    const input = record(raw), link = noteLink(input);
    const receipt = await call.tools.invoke({ name: 'file_read', callId: call.callId + '-read', arguments: {
      path: link.path, ...(typeof input.offset === 'number' && { offset: input.offset }),
      ...(typeof input.length === 'number' && { length: input.length }),
    } });
    const result = receipt.completion;
    if (result.kind !== 'result' || result.outcome !== 'succeeded') {
      const cause = result.kind === 'not_dispatched' ? result.error?.message : undefined;
      throw new Error(cause ?? 'Open this vault as a Varin project and choose a note in its workspace.');
    }
    return { ...link, file: (result.content.data ?? null) as JsonValue };
  });
  provideEffectTool(context, service(manifest, 'create'), async (raw, call): Promise<VarinToolEffectReport> => {
    const input = record(raw), link = noteLink(input);
    if (typeof input.markdown !== 'string') throw new Error('Enter Markdown for the new note.');
    const receipt = await call.tools.invoke({ name: 'file_write', callId: call.callId + '-create',
      arguments: { path: link.path, content: input.markdown, mode: 'create' } });
    const result = receipt.completion;
    if (result.kind === 'result' && result.outcome === 'succeeded') return { status: 'applied', data: link };
    const effect = result.kind === 'not_dispatched' ? 'none' : result.effect;
    const cause = result.kind === 'not_dispatched' ? result.error?.message : undefined;
    return { status: effect === 'none' ? 'rejected' : 'unknown',
      data: { ...link, message: cause ?? 'Varin did not confirm creating the note.' } };
  });
});
