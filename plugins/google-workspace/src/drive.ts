import { ConnectedHttp, objects } from '../../../shared/connected-http.js';
import { eventFile } from '../../../shared/provider-network.js';
import { assertInFolder } from '../../../shared/scoped-folder.js';
import { string } from '../../../shared/host.js';

export const driveScope = 'https://www.googleapis.com/auth/drive.readonly';
const encode = encodeURIComponent;
const folderMime = 'application/vnd.google-apps.folder';
const workspacePrefix = 'application/vnd.google-apps.';
const metadata = 'id,name,mimeType,parents,trashed,modifiedTime,webViewLink,version,size';
const formats: Record<string, { mime: string; suffix: string }> = {
  document: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', suffix: '.docx' },
  spreadsheet: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', suffix: '.xlsx' },
  presentation: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', suffix: '.pptx' },
  drawing: { mime: 'application/pdf', suffix: '.pdf' },
};

export function driveFolderId(raw: unknown) {
  const value = string(raw, 'Google Drive folder link or ID').trim();
  const id = value.match(/\/folders\/([a-zA-Z0-9_-]+)/)?.[1] ?? value;
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Paste a Google Drive folder link or ID.');
  return id;
}

function item(file: Record<string, unknown>) {
  const mimeType = string(file.mimeType, 'Google Drive file type');
  return { id: string(file.id, 'Google Drive file ID'), name: string(file.name, 'Google Drive file name'),
    kind: mimeType === folderMime ? 'folder' : 'file', mimeType,
    parentId: Array.isArray(file.parents) && typeof file.parents[0] === 'string' ? file.parents[0] : null,
    url: typeof file.webViewLink === 'string' ? file.webViewLink : null, updatedAt: typeof file.modifiedTime === 'string' ? file.modifiedTime : null,
    version: typeof file.version === 'string' ? file.version : null, size: typeof file.size === 'string' ? file.size : null, trashed: file.trashed === true };
}

export class Drive {
  constructor(readonly rootId: string, token: string, readonly api = new ConnectedHttp('Google Drive', 'https://www.googleapis.com/drive/v3/', token)) {}

  async meta(id: string, signal: AbortSignal) {
    const query = new URLSearchParams({ fields: metadata, supportsAllDrives: 'true' });
    const selected = item(await this.api.json('files/' + encode(id) + '?' + query, signal));
    if (selected.trashed) throw new Error('The selected Google Drive item is in the trash.');
    return selected;
  }

  async folder(id: string, signal: AbortSignal) {
    const value = await this.meta(id, signal);
    if (value.kind !== 'folder') throw new Error('Use a Google Drive folder ID.');
    await assertInFolder(this.rootId, value, parent => this.meta(parent, signal));
    return value;
  }

  async list(id: string | undefined, cursor: string | undefined, signal: AbortSignal) {
    const folder = await this.folder(id ?? this.rootId, signal);
    const quoted = folder.id.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    const query = new URLSearchParams({ q: "'" + quoted + "' in parents and trashed = false", fields: 'nextPageToken,files(' + metadata + ')',
      supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', pageSize: '100', ...(cursor && { pageToken: cursor }) });
    const result = await this.api.json('files?' + query, signal);
    return { folder, files: objects(result.files).map(item), nextCursor: typeof result.nextPageToken === 'string' ? result.nextPageToken : null };
  }

  async read(id: string, signal: AbortSignal) {
    const info = await this.meta(id, signal);
    await assertInFolder(this.rootId, info, parent => this.meta(parent, signal));
    if (info.kind === 'folder') throw new Error('List the folder to find its files.');
    const workspace = info.mimeType.startsWith(workspacePrefix);
    const exportType = workspace ? formats[info.mimeType.slice(workspacePrefix.length)] : undefined;
    if (workspace && !exportType) throw new Error('This Google Workspace item cannot be downloaded here. Open its original link.');
    const endpoint = 'files/' + encode(info.id) + (exportType ? '/export?' + new URLSearchParams({ mimeType: exportType.mime })
      : '?alt=media&supportsAllDrives=true');
    const response = await this.api.request(endpoint, signal);
    const filename = exportType && !info.name.toLowerCase().endsWith(exportType.suffix) ? info.name + exportType.suffix : info.name;
    const bytes = Buffer.from(await response.arrayBuffer());
    return { info, exported: workspace, file: eventFile(info.id, filename, exportType?.mime ?? info.mimeType, bytes, 'drive-file') };
  }
}
