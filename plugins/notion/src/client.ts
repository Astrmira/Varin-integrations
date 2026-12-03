import { ConnectedHttp, objects } from '../../../shared/connected-http.js';
import { fields } from '../../../shared/provider-network.js';
import { ScopedFolder } from '../../../shared/scoped-folder.js';
import { string } from '../../../shared/host.js';

export type Config = { token: string; root: string };
const encode = encodeURIComponent;

export function pageId(raw: unknown) {
  const value = string(raw, 'Notion page link or ID').trim();
  const id = value.match(/(?:^|[-/])([0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?(?:$|[?#])/i)?.[1];
  if (!id) throw new Error('Paste a Notion page link or UUID.');
  const compact = id.replaceAll('-', '').toLowerCase();
  return compact.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const richText = (value: unknown) => objects(value).map(part => typeof part.plain_text === 'string' ? part.plain_text : '').join('');
function title(row: Record<string, unknown>) {
  for (const prop of Object.values(fields(row.properties))) {
    if (fields(prop).type === 'title') return richText(fields(prop).title);
  }
  return '';
}

export class Notion {
  readonly tree;
  constructor(readonly config: Config, readonly http = new ConnectedHttp('Notion', 'https://api.notion.com/v1/', config.token,
    { 'Notion-Version': '2026-12-01' })) {
    this.tree = new ScopedFolder(config.root, async (parent, cursor, signal) => {
      const query = new URLSearchParams({ page_size: '100', ...(cursor && { start_cursor: cursor }) });
      const page = await this.http.json('blocks/' + encode(parent) + '/children?' + query, signal);
      const items = objects(page.results).flatMap(row => {
        const block = String(row.type), isPage = block === 'child_page';
        if (row.archived || row.in_trash || (!isPage && row.has_children !== true)) return [];
        const data = fields(row[block]);
        return [{ id: pageId(row.id), kind: 'folder', isPage, name: isPage ? String(data.title ?? '') : richText(data.rich_text) || block }];
      });
      return { items, nextCursor: typeof page.next_cursor === 'string' ? page.next_cursor : null };
    });
  }

  async meta(id: string, signal: AbortSignal) {
    const result = await this.http.json('pages/' + encode(id), signal);
    if (result.archived || result.in_trash) throw new Error('The selected Notion page is in the trash.');
    return { id: pageId(result.id), title: title(result), url: string(result.url, 'Notion page URL'),
      updatedAt: typeof result.last_edited_time === 'string' ? result.last_edited_time : null };
  }

  async selected(raw: unknown, signal: AbortSignal) {
    if (raw === undefined) return this.meta(this.config.root, signal);
    const input = fields(raw), path = Array.isArray(input.path) ? input.path.map(pageId) : [];
    const resource = await this.tree.read({ path, id: pageId(input.id) }, signal);
    if (!resource.isPage) throw new Error('Choose a page, rather than one of its sections.');
    return this.meta(resource.id, signal);
  }

  async markdown(raw: unknown, signal: AbortSignal) {
    const meta = await this.selected(raw, signal);
    const value = await this.http.json('pages/' + encode(meta.id) + '/markdown?markdown_version=v2', signal);
    if (typeof value.markdown !== 'string') throw new Error('Notion did not return Markdown for this page.');
    return { ...meta, markdown: value.markdown, truncated: value.truncated === true,
      unknownBlockIds: Array.isArray(value.unknown_block_ids) ? value.unknown_block_ids.filter(id => typeof id === 'string') as string[] : [] };
  }

  async append(meta: Awaited<ReturnType<Notion['meta']>>, content: string, signal: AbortSignal) {
    const result = await this.http.json('pages/' + encode(meta.id) + '/markdown', signal, {
      method: 'PATCH', body: { type: 'insert_content', markdown_version: 'v2',
        insert_content: { content, position: { type: 'end' } } },
    });
    if (result.object !== 'page_markdown' || pageId(result.id) !== meta.id) throw new Error('Notion did not confirm the page update.');
    const warnings = objects(result.warnings).flatMap(warning => typeof warning.message === 'string' ? [warning.message] : []);
    return { pageId: meta.id, url: meta.url, ...(warnings.length && { warnings }) };
  }
}
