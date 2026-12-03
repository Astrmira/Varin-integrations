import { record } from '../../../shared/host.js';
import { FeishuApi, FeishuError } from '../../../shared/feishu-api.js';

export class FeishuDrive extends FeishuApi {
  async driveChildren(folder: string, cursor: string | undefined, signal: AbortSignal) {
    const query = new URLSearchParams({ folder_token: folder, page_size: '100', ...(cursor && { page_token: cursor }) });
    return record((await this.json(await this.request('/drive/v1/files?' + query, signal))).data);
  }

  async documentText(type: 'doc' | 'docx', token: string, signal: AbortSignal) {
    const path = type === 'docx' ? '/docx/v1/documents/' : '/doc/v2/';
    const data = record((await this.json(await this.request(path + encodeURIComponent(token) + '/raw_content', signal))).data);
    if (typeof data.content !== 'string') throw new Error('Feishu did not return document text.');
    return data.content;
  }

  async driveFile(token: string, signal: AbortSignal) {
    const response = await this.request('/drive/v1/files/' + encodeURIComponent(token) + '/download', signal);
    if (!response.ok) throw new FeishuError(response.status);
    const mime = response.headers.get('content-type') ?? 'application/octet-stream';
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!response.headers.has('content-disposition') && mime.startsWith('application/json')) {
      let value;
      try { value = JSON.parse(bytes.toString('utf8')); } catch { /* It may be a regular file. */ }
      if (typeof value?.code === 'number' && value.code !== 0) throw new FeishuError(response.status, value.code);
    }
    return { bytes, mime };
  }
}
