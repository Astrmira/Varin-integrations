import { spawnSync } from 'node:child_process';
import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const cli = await realpath(path.join(root, 'node_modules', '@varin', 'extension-cli', 'dist', 'cli.js'));
const [command, selected] = process.argv.slice(2);
if (!['build', 'check', 'release'].includes(command)) throw new Error('Expected build, check or release');

const plugins = (await readdir(path.join(root, 'plugins'), { withFileTypes: true }))
  .filter(entry => entry.isDirectory() && (!selected || entry.name === selected)).map(entry => entry.name).sort();
if (!plugins.length) throw new Error(`Unknown plugin ${selected ?? ''}`);
for (const plugin of plugins) {
  const directory = path.join(root, 'plugins', plugin);
  const manifest = JSON.parse(await readFile(path.join(directory, 'varin.extension.json'), 'utf8'));
  const args = command === 'release' ? ['--output', path.join(root, 'artifacts', plugin, manifest.version), '--platform', 'any', '--arch', 'any'] : [];
  const result = spawnSync(process.execPath, [cli, command, directory, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
