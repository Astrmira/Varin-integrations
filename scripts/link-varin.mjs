import { access, lstat, mkdir, readlink, symlink } from 'node:fs/promises';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const source = path.resolve(process.argv[2] ?? process.env.VARIN_SOURCE ?? path.join(repo, '..', 'Varin'));
const packages = ['extension-contract', 'extension-sdk', 'extension-cli'];
const scope = path.join(repo, 'node_modules', '@varin');

for (const name of packages) {
  const entry = path.join(source, 'packages', name, 'dist', name === 'extension-cli' ? 'cli.js' : 'index.js');
  await access(entry).catch(() => {
    throw new Error(`Build the Varin author SDK first. Missing ${entry}. See README.md for the supported source revision.`);
  });
}

await mkdir(scope, { recursive: true });
for (const name of packages) {
  const destination = path.join(scope, name);
  const target = path.join(source, 'packages', name);
  const current = await lstat(destination).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!current) await symlink(target, destination, process.platform === 'win32' ? 'junction' : 'dir');
  else if (!current.isSymbolicLink() || path.resolve(scope, await readlink(destination)).toLowerCase() !== target.toLowerCase()) {
    throw new Error(`${destination} already points to a different SDK. Use a clean npm ci before linking.`);
  }
}
