import { string } from './host.js';

export type FolderItem = { id: string; kind: string };
export type FolderRef = { path: string[]; id: string };

export function folderPath(value: unknown) {
  return Array.isArray(value) ? value.map(id => string(id, 'Folder ID')) : [];
}

export interface FolderPage<Item extends FolderItem> {
  items: Item[];
  nextCursor: string | null;
}

export class ScopedFolder<Item extends FolderItem> {
  constructor(readonly root: string, readonly children: (id: string, cursor: string | undefined, signal: AbortSignal) => Promise<FolderPage<Item>>) {}

  async #child(parent: string, id: string, signal: AbortSignal) {
    let cursor: string | undefined;
    do {
      const page = await this.children(parent, cursor, signal);
      const selected = page.items.find(item => item.id === id);
      if (selected) return selected;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    throw new Error('This item is no longer in the connected folder at the given path. List the folder again.');
  }

  async #folder(path: string[], signal: AbortSignal) {
    let parent = this.root;
    for (const id of path) {
      const value = await this.#child(parent, id, signal);
      if (value.kind !== 'folder') throw new Error('Use a folder path returned by the list tool.');
      parent = value.id;
    }
    return parent;
  }

  async list(path: string[], cursor: string | undefined, signal: AbortSignal) {
    const page = await this.children(await this.#folder(path, signal), cursor, signal);
    return { ...page, items: page.items.map(item => ({ ...item, ref: { path, id: item.id } })) };
  }

  async read(ref: FolderRef, signal: AbortSignal) {
    return this.#child(await this.#folder(ref.path, signal), ref.id, signal);
  }
}

/** Validate the provider's current parent chain before reading outside a folder listing. */
export async function assertInFolder<Item extends { id: string; parentId: string | null }>(
  rootId: string, item: Item, parent: (id: string) => Promise<Item>,
) {
  const seen = new Set<string>();
  let current = item;
  while (current.id !== rootId) {
    if (!current.parentId || seen.has(current.id)) throw new Error('This item is outside the connected folder.');
    seen.add(current.id);
    if (current.parentId === rootId) return;
    current = await parent(current.parentId);
  }
}
