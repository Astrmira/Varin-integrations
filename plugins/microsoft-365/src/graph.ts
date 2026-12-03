import type { VarinIncomingEvent } from '@varin/extension-sdk';
import { watchDelta, type EventSink } from '../../../shared/event-source.js';
import { fields } from '../../../shared/provider-network.js';
import { readJson, string } from '../../../shared/host.js';
import { prepareDispatch, ProviderFailure } from '../../../shared/provider-error.js';
import type { Token } from './oauth.js';

const origin = 'https://graph.microsoft.com';
const base = origin + '/v1.0';
export const rows = (raw: unknown) => Array.isArray(raw) ? raw.map(fields) : [];
export const encode = encodeURIComponent;
export class GraphError extends ProviderFailure {
  constructor(status: number, code?: string) {
    super(status === 412 ? 'This item changed. Read its current version before editing.' :
      'Microsoft Graph request failed (HTTP ' + status + '). Check the account’s permissions and item access.', status, code);
  }
}

export class Graph {
  #token?: Token;
  constructor(private readonly access: () => Promise<Token>, readonly fetcher: typeof fetch = fetch) {}

  async request(path: string, method: string, signal: AbortSignal, body?: Record<string, unknown>, headers?: Record<string, string>) {
    const url = new URL(path.startsWith('/') ? base + path : path);
    if (url.origin !== origin || !url.pathname.startsWith('/v1.0/') || url.username || url.password || url.hash)
      throw new Error('Microsoft Graph returned an invalid continuation address.');
    if (!this.#token || this.#token.expiresAt && this.#token.expiresAt - Date.now() < 60_000) this.#token = await prepareDispatch(this.access);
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

  async watch(path: string | (() => string), initial: string | null, owner: EventSink, signal: AbortSignal,
    toEvent: (item: Record<string, unknown>, baseline: number | undefined) => Promise<VarinIncomingEvent | undefined>) {
    type Checkpoint = { next: string; from?: number; window?: string; lastPoll?: number };
    const start = (from: number): Checkpoint & { from: number } => {
      if (typeof path === 'string') return { next: path, from };
      const window = path();
      return { next: window, from, window };
    };
    return watchDelta<Checkpoint>(initial, () => start(Date.now()), owner, signal, async (state, cycleStarted) => {
      const from = state.from;
      let page: Record<string, unknown>;
      try { page = await this.get(state.next, signal); }
      catch (error) {
        if (!(error instanceof GraphError) || error.status !== 410 || state.next === (state.window ?? path)) throw error;
        return { reset: start(Date.now()) };
      }
      const continuation = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : undefined;
      const next = continuation ?? string(page['@odata.deltaLink'], 'Microsoft Graph delta link');
      async function* events() {
        for (const item of rows(page.value)) {
          const event = await toEvent(item, from);
          if (event) yield event;
        }
      }
      return { checkpoint: { next, window: state.window, lastPoll: state.window ? continuation ? state.lastPoll : cycleStarted : undefined,
        ...(from !== undefined && continuation && { from }) },
        events: events(), more: !!continuation };
    }, typeof path === 'function' ? (state, previous, since) => {
      const next = start(previous.lastPoll ?? since);
      if (next.window !== state.window) return next;
    } : undefined);
  }
}
