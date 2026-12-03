import type { JsonObject, JsonValue, VarinExtensionManifest, VarinExtensionServiceProvision } from '@varin/extension-contract';
import { credentialNamespace, credentials, type VarinBrokeredHostContext, type VarinHostCapabilityClient } from '@varin/extension-sdk';

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object.');
  return value as Record<string, unknown>;
}

export function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  return value;
}

export function safeFilename(value: unknown, fallback: string) {
  return typeof value === 'string' && value.trim()
    ? value.replaceAll(/[\\/\u0000-\u001f\u007f]/g, '_').trim().replace(/^[.]+$/, '') || fallback : fallback;
}

export async function readJson(response: Response): Promise<Record<string, unknown>> {
  try { return record(await response.json()); }
  catch { throw new Error(`Provider returned an unreadable response (HTTP ${response.status}).`); }
}

export function service(manifest: VarinExtensionManifest, suffix: string): VarinExtensionServiceProvision {
  const match = manifest.provides?.services?.find(entry => entry.id === `${manifest.id}.${suffix}`);
  if (!match) throw new Error(`The package has no ${suffix} service declaration.`);
  return match;
}

export async function connectionDocument(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient) {
  const namespace = await credentialNamespace(capabilities);
  return context.storage.open({ scope: 'application', key: `connections/${namespace}`, schemaVersion: 1 });
}

export function connectionEntries(doc: Awaited<ReturnType<typeof connectionDocument>>): JsonObject {
  const entries = doc.snapshot.document.data.connections;
  return entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {};
}

export async function publicConnections(doc: Awaited<ReturnType<typeof connectionDocument>>, capabilities: VarinHostCapabilityClient) {
  return Promise.all(Object.entries(connectionEntries(doc)).map(async ([connectionId, config]) => {
    const value = record(config);
    const metadata = await credentials(capabilities, connectionId).inspect();
    return { connectionId, displayName: string(value.displayName, 'Connection name'), connected: metadata.connected,
      ...(metadata.accountId ? { account: metadata.accountId } : {}) };
  }));
}

export async function writeConnection(doc: Awaited<ReturnType<typeof connectionDocument>>, id: string, value: JsonValue) {
  // The extension store checks this revision. A stale settings page can reload and retry.
  await doc.update({ ...doc.snapshot.document.data, connections: { ...connectionEntries(doc), [id]: value } }, doc.snapshot.document.revision);
}

export function connectionAccounts(context: VarinBrokeredHostContext) {
  const accounts = async ({ capabilities }: { capabilities: VarinHostCapabilityClient }) =>
    publicConnections(await connectionDocument(context, capabilities), capabilities);
  return {
    accounts,
    connections: async (call: Parameters<typeof accounts>[0]) => (await accounts(call)).filter(entry => entry.connected)
      .map(({ connectionId, displayName }) => ({ connectionId, displayName })),
  };
}

const connectionChanges = new Map<string, Promise<unknown>>();
async function changeConnection<T>(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient,
  change: (doc: Awaited<ReturnType<typeof connectionDocument>>) => Promise<T>) {
  const namespace = await credentialNamespace(capabilities);
  const result = (connectionChanges.get(namespace) ?? Promise.resolve()).then(async () =>
    change(await context.storage.open({ scope: 'application', key: `connections/${namespace}`, schemaVersion: 1 })));
  const settled = result.catch(() => undefined);
  connectionChanges.set(namespace, settled);
  try { return await result; }
  finally { if (connectionChanges.get(namespace) === settled) connectionChanges.delete(namespace); }
}

export function saveKeyConnection(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient,
  id: string, settings: JsonObject, key: string, credentialId = id) {
  return changeConnection(context, capabilities, async doc => {
    await writeConnection(doc, id, settings);
    await credentials(capabilities, credentialId).saveKey(key);
  });
}

export function saveConnectionSettings(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient,
  id: string, settings: JsonObject) {
  return changeConnection(context, capabilities, doc => writeConnection(doc, id, settings));
}

export function disconnectConnection(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient, raw: unknown) {
  const id = string(raw, 'Connection');
  return changeConnection(context, capabilities, async () => {
    await credentials(capabilities, id).remove();
    return null;
  });
}

export function removeConnection(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient,
  raw: unknown, extra?: (id: string) => string) {
  const id = string(raw, 'Connection');
  return changeConnection(context, capabilities, async doc => {
    const entries = connectionEntries(doc);
    if (!Object.hasOwn(entries, id)) return null;
    const connection = credentials(capabilities, id);
    const metadata = await connection.inspect();
    if (metadata.connected) throw new Error('Disconnect this connection before removing it.');
    // Removing it also cancels any authorization attempt that still owns this slot.
    await connection.remove();
    if (extra) await credentials(capabilities, extra(id)).remove();
    const connections = { ...entries };
    delete connections[id];
    await doc.update({ ...doc.snapshot.document.data, connections }, doc.snapshot.document.revision);
    return null;
  });
}
