import { attachmentUrl, eventFile, fields } from '../../../shared/provider-network.js';
import { assertInFolder } from '../../../shared/scoped-folder.js';
import { string } from '../../../shared/host.js';
import { encode, Graph, rows } from './graph.js';

const metadata = 'id,name,folder,file,size,parentReference,lastModifiedDateTime,eTag,webUrl';
const query = (parameters: Record<string, string>) => '?' + new URLSearchParams(parameters);
const encodedPath = (path: string) => path.split('/').map(encode).join('/');
const base = '/me/drive';

export function drivePath(raw: unknown) {
  const input = string(raw, 'OneDrive folder path').trim();
  if (input === '/') return input;
  const value = input.replace(/^\/|\/$/g, '');
  if (!value || value.split('/').some(part => !part || part === '.' || part === '..' || /[:\\\0]/.test(part)))
    throw new Error('Enter a path within your OneDrive, such as Projects/Varin.');
  return value;
}

function item(row: Record<string, unknown>) {
  const file = fields(row.file);
  const directory = Boolean(row.folder);
  return { id: string(row.id, 'OneDrive item ID'), name: string(row.name, 'OneDrive item name'),
    kind: directory ? 'folder' : row.file ? 'file' : 'other', parentId: typeof fields(row.parentReference).id === 'string' ? String(fields(row.parentReference).id) : null,
    mimeType: typeof file.mimeType === 'string' ? file.mimeType : null, size: typeof row.size === 'number' ? row.size : null,
    url: typeof row.webUrl === 'string' ? row.webUrl : null, updatedAt: typeof row.lastModifiedDateTime === 'string' ? row.lastModifiedDateTime : null,
    version: typeof row.eTag === 'string' ? row.eTag : null };
}

export class OneDrive extends Graph {
  async root(folder: string, signal: AbortSignal) {
    const selector = folder === '/' ? '/root' : '/root:/' + encodedPath(folder);
    const root = item(await this.get(base + selector + query({ $select: metadata }), signal));
    if (root.kind !== 'folder') throw new Error('Choose a OneDrive folder.');
    return root;
  }

  async list(folder: string, id: string | undefined, cursor: string | undefined, signal: AbortSignal) {
    const root = await this.root(folder, signal);
    const selected = id && id !== root.id ? (await this.#inside(root.id, id, signal)).info : root;
    if (selected.kind !== 'folder') throw new Error('Choose a OneDrive folder from the previous listing.');
    const page = await this.get(base + '/items/' + encode(selected.id) + '/children' +
      query({ $select: metadata, $top: '100', ...(cursor && { $skiptoken: cursor }) }), signal);
    const next = typeof page['@odata.nextLink'] === 'string' ? new URL(page['@odata.nextLink']).searchParams.get('$skiptoken') : null;
    if (page['@odata.nextLink'] && !next) throw new Error('OneDrive did not provide the next folder page token.');
    return { folder: selected, items: rows(page.value).map(item), nextCursor: next };
  }

  async #inside(rootId: string, id: string, signal: AbortSignal) {
    const resource = (id: string) => base + '/items/' + encode(id);
    const raw = await this.get(resource(id) + query({ $select: metadata + ',@microsoft.graph.downloadUrl' }), signal);
    const info = item(raw);
    await assertInFolder(rootId, info, async parent =>
      item(await this.get(resource(parent) + query({ $select: 'id,name,parentReference,folder' }), signal)));
    return { info, downloadUrl: raw['@microsoft.graph.downloadUrl'] };
  }

  async read(folder: string, id: string, signal: AbortSignal) {
    const root = await this.root(folder, signal), { downloadUrl, info } = await this.#inside(root.id, id, signal);
    if (info.kind !== 'file') throw new Error('Choose a file from the connected OneDrive folder.');
    // Graph issues a pre-authenticated download URL. Never send the Graph access token to it.
    const url = attachmentUrl(downloadUrl, 'OneDrive', ['sharepoint.com', '1drv.com', 'onedrive.com', 'storage.live.com', 'sharepointonline.com']);
    const response = await this.fetcher(url, { signal, redirect: 'error' });
    if (!response.ok) throw new Error('OneDrive did not return the requested file (HTTP ' + response.status + ').');
    const bytes = Buffer.from(await response.arrayBuffer());
    return { info, file: eventFile(info.id, info.name, info.mimeType ?? response.headers.get('content-type'), bytes, 'onedrive-file') };
  }
}
