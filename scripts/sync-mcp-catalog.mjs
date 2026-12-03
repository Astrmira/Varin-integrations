import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
const varin = path.resolve(args.find(argument => argument !== '--check') ?? process.env.VARIN_SOURCE ?? path.join(import.meta.dirname, '..', '..', 'Varin'));
const source = new URL('../mcp/catalog.json', import.meta.url);
const target = path.join(varin, 'packages/web/application-host/lib/mcp/official-catalog.json');
const normalize = text => text.replaceAll('\r\n', '\n');
const catalog = normalize(await readFile(source, 'utf8')).trimEnd() + '\n';
if (args.includes('--check')) {
  if (normalize(await readFile(target, 'utf8')).trimEnd() !== catalog.trimEnd()) {
    throw new Error('The Varin catalog snapshot differs. Run node scripts/sync-mcp-catalog.mjs and update the Varin checkout.');
  }
} else {
  await writeFile(target, catalog);
}
