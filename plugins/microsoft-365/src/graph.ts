import { setTimeout as delay } from 'node:timers/promises';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { EventSink } from '../../../shared/enterprise-host.js';
import { fields } from '../../../shared/provider-network.js';
import { readJson, string } from '../../../shared/host.js';
import type { Token } from './oauth.js';

const origin = 'https://graph.microsoft.com';
const base = origin + '/v1.0';
export const rows = (raw: unknown) => Array.isArray(raw) ? raw.map(fields) : [];
export const encode = encodeURIComponent;
export class GraphError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(status === 412 ? 'This item changed. Read its current version before editing.' :
      'Microsoft Graph declined the operation (HTTP ' + status + '). Check the account’s permissions and item access.');
  }
}

export class Graph {
  #token?: Token;
  constructor(private readonly access: () => Promise<Token>, readonly fetcher: typeof fetch = fetch) {}

  async request(path: string, method: string, signal: AbortSignal, body?: Record<string, unknown>, headers?: Record<string, string>) {
    const url = new URL(path.startsWith('/') ? base + path : path);
    if (url.origin !== origin || !url.pathname.startsWith('/v1.0/') || url.username || url.password || url.hash)
      throw new Error('Microsoft Graph returned an invalid continuation address.');
    if (!this.#token || this.#token.expiresAt && this.#token.expiresAt - Date.now() < 60_000) this.#token = await this.access();
    const response = await this.fetcher(url, { method, redirect: 'error', signal, headers: {
      Authorization: 'Bearer ' + this.#token.accessToken, Prefer: 'IdType="ImmutableId", outlook.body-content-type="text", outlook.timezone="UTC"',
      ...(body && { 'Content-Type': 'application/json' }), ...headers,
    }, ...(body && { body: JSON.stringify(body) }) });
    if (!response.ok) {
      const value = fields((await readJson(response).catch(() => ({})) as Record<string, unknown>).error);
      throw new GraphError(response.status, typeof value.code === 'string' ? value.code : undefined);
    }
    return response;
  }

  async get(path: string, signal: AbortSignal) { return readJson(await this.request(path, 'GET', signal)); }
  async post(path: string, body: Record<string, unknown>, signal: AbortSignal) { return readJson(await this.request(path, 'POST', signal, body)); }

  async *pages(path: string, signal: AbortSignal) {
    let url: string | undefined = path;
    while (url) {
      const page = await this.get(url, signal);
      yield rows(page.value);
      url = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : undefined;
    }
  }

  async watch(path: string, initial: string | null, owner: EventSink, signal: AbortSignal,
    toEvent: (item: Record<string, unknown>, baseline: number | undefined) => Promise<VarinIncomingEvent | undefined>) {
    type Checkpoint = { next: string; from?: number };
    let cursor = initial;
    let state: Checkpoint = initial ? JSON.parse(initial) as Checkpoint : { next: path, from: Date.now() };
    let ready = false;
    while (!signal.aborted) {
      const from = state.from;
      let page;
      try { page = await this.get(state.next, signal); }
      catch (error) {
        if (!(error instanceof GraphError) || error.status !== 410 || state.next === path) throw error;
        const from = Date.now();
        state = { next: path, from };
        cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(state), coverage: { kind: 'from', fromMs: from }, events: [] })).cursor;
        ready = true;
        continue;
      }
      const continuation = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : undefined;
      const next = continuation ?? string(page['@odata.deltaLink'], 'Microsoft Graph delta link');
      for (const item of rows(page.value)) {
        const event = await toEvent(item, from);
        if (event) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [event] })).cursor;
      }
      state = { next, ...(from !== undefined && continuation !== undefined && { from }) };
      const checkpoint = JSON.stringify(state);
      if (!ready || cursor !== checkpoint) {
        cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: checkpoint,
          ...(!ready && from !== undefined && { coverage: { kind: 'from', fromMs: from } }), events: [] })).cursor;
        ready = true;
      }
      if (!continuation) await delay(30_000, undefined, { signal });
    }
  }
}
