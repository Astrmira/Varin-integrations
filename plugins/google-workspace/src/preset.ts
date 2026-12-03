const googleScope = (name: string) => `https://www.googleapis.com/auth/${name}`;
export const products = {
  gmail: { title: 'Gmail', url: 'https://gmailmcp.googleapis.com/mcp/v1', read: ['gmail.readonly'], write: ['gmail.compose'] },
  calendar: { title: 'Google Calendar', url: 'https://calendarmcp.googleapis.com/mcp/v1',
    read: ['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly'], write: ['calendar.events'] },
  people: { title: 'Google People', url: 'https://people.googleapis.com/mcp/v1', read: ['contacts.readonly', 'userinfo.profile'], write: [] },
  tasks: { title: 'Google Tasks', url: 'https://tasksmcp.googleapis.com/mcp/v1', read: ['tasks.readonly'], write: ['tasks'] },
  drive: { title: 'Google Drive', url: 'https://drivemcp.googleapis.com/mcp/v1', read: ['drive.readonly'], write: ['drive.file'] },
  docs: { title: 'Google Docs', url: 'https://docsmcp.googleapis.com/mcp/v1', read: ['documents.readonly', 'drive.readonly'], write: ['documents', 'drive.file'] },
  sheets: { title: 'Google Sheets', url: 'https://sheetsmcp.googleapis.com/mcp/v1', read: ['spreadsheets.readonly', 'drive.readonly'], write: ['spreadsheets', 'drive.file'] },
  slides: { title: 'Google Slides', url: 'https://slidesmcp.googleapis.com/mcp/v1', read: ['presentations.readonly', 'drive.readonly'], write: ['presentations', 'drive.file'] },
} as const;

export type Product = keyof typeof products;

export function mcpPreset(client: { id: string; secret?: string }, selected: Array<{ product: Product; write: boolean }>, label: string) {
  const account = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const mcpServers = Object.fromEntries(selected.map(({ product, write }) => {
    const reference = products[product];
    return [[`google-${product}`, account].filter(Boolean).join('-'), {
      type: 'http', url: reference.url,
      oauth: { clientId: client.id, ...(client.secret ? { clientSecret: client.secret } : {}),
        scope: [...reference.read, ...(write ? reference.write : [])].map(googleScope).join(' ') },
    }];
  }));
  return { mcpServers };
}
