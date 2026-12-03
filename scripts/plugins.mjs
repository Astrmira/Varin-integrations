import { spawnSync } from 'node:child_process';
import { readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { syncPluginContract } from './plugin-contract.mjs';

const root = path.resolve(import.meta.dirname, '..');
const cli = await realpath(path.join(root, 'node_modules', '@varin', 'extension-cli', 'dist', 'cli.js'));
const [command, selected] = process.argv.slice(2);
if (!['build', 'check', 'release', 'sync-manifests'].includes(command)) throw new Error('Expected build, check, release or sync-manifests');

const plugins = (await readdir(path.join(root, 'plugins'), { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && (!selected || entry.name === selected)).map(entry => entry.name).sort();
if (!plugins.length) throw new Error(`Unknown plugin ${selected ?? ''}`);
for (const plugin of plugins) {
  const directory = path.join(root, 'plugins', plugin);
  const manifestPath = path.join(directory, 'varin.extension.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const expected = syncPluginContract(structuredClone(manifest));
  if (command === 'sync-manifests') {
    if (!isDeepStrictEqual(manifest, expected)) await writeFile(manifestPath, JSON.stringify(expected, null, 2) + '\n');
    continue;
  }
  if (!isDeepStrictEqual(manifest, expected)) throw new Error(`${plugin}: run npm run sync-manifests to refresh the shared contract.`);
  const args = command === 'release' ? ['--output', path.join(root, 'artifacts', plugin, manifest.version), '--platform', 'any', '--arch', 'any'] : [];
  const result = spawnSync(process.execPath, [cli, command, directory, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
