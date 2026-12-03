import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const marketplace = resolve(process.argv[2] ?? fileURLToPath(new URL('../../Varin-plugins/', import.meta.url)));
const source = fileURLToPath(new URL('../mcp/catalog.json', import.meta.url));
const result = spawnSync(process.execPath, ['scripts/catalog.mjs', 'build', '--mcp', source], { cwd: marketplace, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
