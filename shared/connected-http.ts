import { createHash } from 'node:crypto';
import type { JsonObject } from '@varin/extension-contract';
import type { VarinToolEffectReport } from '@varin/extension-sdk';
import { fields } from './provider-network.js';
import { dispatchPreparationCause, ProviderFailure, retryDelay } from './provider-error.js';

export const objects = (value: unknown) => Array.isArray(value) ? value.map(fields) : [];
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const digest = (value: unknown) => sha256(JSON.stringify(value));

export class HttpFailure extends ProviderFailure {
  constructor(readonly provider: string, status: number, code?: string, readonly retryAt?: number) {
    super(provider + ' returned HTTP ' + status + (code ? ' (' + code + ')' : '') + '.', status, code);
  }
}

type Request = { method?: string; body?: Record<string, unknown> | URLSearchParams; headers?: Record<string, string> };

export class ConnectedHttp {
  readonly #base: URL;
  constructor(readonly provider: string, base: string, readonly token: string, readonly headers: Record<string, string> = {},
    readonly fetcher: typeof fetch = fetch) { this.#base = new URL(base); }

  async request(path: string, signal: AbortSignal, { method = 'GET', body, headers }: Request = {}, accepted: number[] = []) {
    const url = new URL(path, this.#base);
    if (this.#base.origin !== url.origin || !url.pathname.startsWith(this.#base.pathname) || url.username || url.password || url.hash)
      throw new Error(this.provider + ' returned an unexpected API address.');
    const response = await this.fetcher(url, {
      method, signal, redirect: 'error',
      headers: { Authorization: 'Bearer ' + this.token, ...this.headers,
        ...(body && !(body instanceof URLSearchParams) && { 'Content-Type': 'application/json' }), ...headers },
      ...(body && { body: body instanceof URLSearchParams ? body : JSON.stringify(body) }),
    });
    if (!response.ok && !accepted.includes(response.status)) {
      const error = fields(await response.json().catch(() => ({})));
      const rawCode = fields(error.error).code ?? error.code ?? error.error_tag;
      const code = typeof rawCode === 'string' && /^[\w-]+$/.test(rawCode) ? rawCode : undefined;
      const retry = retryDelay(response.headers.get('retry-after'));
      const rateReset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
      const retryAt = retry !== undefined ? Date.now() + retry
        : response.headers.get('x-ratelimit-remaining') === '0' ? rateReset : undefined;
      throw new HttpFailure(this.provider, response.status, code, retryAt);
    }
    return response;
  }

  async json(path: string, signal: AbortSignal, init?: Request) {
    const result = await this.request(path, signal, init);
    return fields(await result.json());
  }
}

/** Only call after validating the original input. Unknown writes are never retried here. */
export async function providerEffect(run: () => Promise<JsonObject>, failureMessage: string): Promise<VarinToolEffectReport> {
  try { return { status: 'applied', data: await run() }; }
  catch (error) {
    if (error instanceof ProviderFailure && error.rejected) return { status: 'rejected', data: { message: error.message, status: error.status } };
    const cause = dispatchPreparationCause(error);
    if (cause !== undefined) return { status: 'rejected', data: { message: cause instanceof Error ? cause.message : failureMessage } };
    return { status: 'unknown', data: { message: failureMessage } };
  }
}
