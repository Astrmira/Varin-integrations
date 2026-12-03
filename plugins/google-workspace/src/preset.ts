import catalog from '../../../mcp/catalog.json' with { type: 'json' };

type ProductEntry = { title: string; url: string; read: string[]; write: string[] };
export type Product = 'gmail' | 'calendar' | 'people' | 'tasks' | 'drive' | 'docs' | 'sheets' | 'slides';

export const products = Object.fromEntries(catalog.flatMap(service =>
  service.group === 'google-workspace' && service.auth.read
    ? [[service.id.slice('google-'.length), { title: service.name, url: service.url, read: service.auth.read, write: service.auth.write ?? [] }]]
    : [],
)) as Record<Product, ProductEntry>;

export function mcpPreset(client: { id: string; secret?: string }, selected: Array<{ product: Product; write: boolean }>, label: string) {
  const account = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const mcpServers = Object.fromEntries(selected.map(({ product, write }) => {
    const reference = products[product];
    return [['google-' + product, account].filter(Boolean).join('-'), {
      type: 'http', url: reference.url,
      oauth: { clientId: client.id, ...(client.secret ? { clientSecret: client.secret } : {}),
        scope: [...reference.read, ...(write ? reference.write : [])].join(' ') },
    }];
  }));
  return { mcpServers };
}
