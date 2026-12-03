import type { JsonObject } from '@varin/extension-contract';
import { credentialNamespace, type VarinBrokeredHostContext, type VarinHostCapabilityClient } from '@varin/extension-sdk';
import { digest } from './connected-http.js';

export interface WriteReceipts {
  find(id: string, object?: string): Promise<JsonObject>;
  save(id: string, receipt: JsonObject): Promise<void>;
  during<T>(object: string, write: () => Promise<T>): Promise<T>;
}

const inFlight = new Map<string, Set<Promise<unknown>>>();

export async function writeReceipts(context: VarinBrokeredHostContext, capabilities: VarinHostCapabilityClient,
  connectionId: string, account: string): Promise<WriteReceipts> {
  const scope = digest([await credentialNamespace(capabilities), connectionId, account]);
  const open = (id: string) => context.storage.open({
    scope: 'application', key: `write-receipts/${scope}/${digest(id)}`, schemaVersion: 1,
  });
  const activeKey = (object: string) => JSON.stringify([scope, object]);
  return {
    async find(id, object) {
      // A poll can observe a change while the provider's write receipt is
      // still in flight in this broker. Wait only for writes to that object.
      if (object !== undefined) await Promise.allSettled(inFlight.get(activeKey(object)) ?? []);
      return (await open(id)).snapshot.document.data;
    },
    async save(id, receipt) {
      const document = await open(id);
      await document.update(receipt, document.snapshot.document.revision);
    },
    async during(object, write) {
      const key = activeKey(object);
      const pending = inFlight.get(key) ?? new Set<Promise<unknown>>();
      const result = Promise.resolve().then(write);
      pending.add(result);
      inFlight.set(key, pending);
      try { return await result; }
      finally {
        pending.delete(result);
        if (!pending.size) inFlight.delete(key);
      }
    },
  };
}
