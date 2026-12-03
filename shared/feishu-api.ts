import { readJson, record, string } from './host.js';
import { ProviderFailure, rejectedHttpStatus, tokenExpiresAt } from './provider-error.js';

export type FeishuCredentials = { appId: string; appSecret: string; platform: 'feishu' | 'lark' };
export const domains = { feishu: 'https://open.feishu.cn', lark: 'https://open.larksuite.com' } as const;

export class FeishuError extends ProviderFailure {
  constructor(status: number, code?: number) {
    super(`Feishu request failed (HTTP ${status}${code === undefined ? '' : `, code ${code}`}).`,
      status, code, rejectedHttpStatus(status) || status < 400 && code !== undefined);
  }
}

export function parseCredentials(value: unknown): FeishuCredentials {
  const input = record(value);
  if (input.platform !== 'feishu' && input.platform !== 'lark') throw new Error('Choose Feishu or Lark.');
  return { appId: string(input.appId, 'App ID').trim(), appSecret: string(input.appSecret, 'App Secret').trim(), platform: input.platform };
}

export class FeishuApi {
  readonly domain: string;
  #token?: { value: string; expiresAt: number };
  #refresh?: Promise<string>;

  constructor(readonly config: FeishuCredentials, readonly fetch: typeof globalThis.fetch = globalThis.fetch) {
    this.domain = domains[config.platform];
  }

  protected async json(response: Response): Promise<Record<string, unknown>> {
    const data = await readJson(response);
    const code = typeof data.code === 'number' ? data.code : undefined;
    if (!response.ok || code !== 0) throw new FeishuError(response.status, code && code !== 0 ? code : undefined);
    return data;
  }

  protected authenticate(signal: AbortSignal): Promise<string> {
    if (this.#token && this.#token.expiresAt > Date.now()) return Promise.resolve(this.#token.value);
    if (!this.#refresh) this.#refresh = (async () => {
      const response = await this.fetch(`${this.domain}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: this.config.appId, app_secret: this.config.appSecret }), signal,
      });
      const body = await this.json(response);
      const value = string(body.tenant_access_token, 'Tenant access token');
      this.#token = { value, expiresAt: tokenExpiresAt(body.expire) };
      return value;
    })().finally(() => { this.#refresh = undefined; });
    return this.#refresh;
  }

  protected async request(path: string, signal: AbortSignal, body?: Record<string, unknown> | FormData, token?: string): Promise<Response> {
    const authorization = `Bearer ${token ?? await this.authenticate(signal)}`;
    return this.fetch(`${this.domain}/open-apis${path}`, {
      headers: { Authorization: authorization, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) } : {}), redirect: 'error', signal,
    });
  }
}
