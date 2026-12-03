import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { JsonObject, VarinCredentialAuthenticationCall, VarinCredentialAuthenticationResult, VarinCredentialValue } from '@varin/extension-contract';
import { readJson, record, string } from '../../../shared/host.js';

export const gmailReadOnly = 'https://www.googleapis.com/auth/gmail.readonly';
export const watchRedirect = 'http://127.0.0.1:53682/google-workspace/callback';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';

type Client = { clientId: string; clientSecret?: string };
type Token = Extract<VarinCredentialValue, { kind: 'oauth' }>;

export function googleDesktopClient(raw: unknown): Client {
  const input = record(raw);
  const installed = record(input.installed);
  const clientId = string(installed.client_id, 'Desktop OAuth client ID');
  if (!clientId.endsWith('.apps.googleusercontent.com')) throw new Error('Select the JSON downloaded for a Google Desktop OAuth client.');
  return { clientId, ...(typeof installed.client_secret === 'string' && installed.client_secret ? { clientSecret: installed.client_secret } : {}) };
}

function equals(first: string, second: string) {
  const a = Buffer.from(first), b = Buffer.from(second);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function beginGoogle(client: Client, provider: string, connectionId: string, scope = gmailReadOnly): VarinCredentialAuthenticationResult {
  const state = randomBytes(24).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({ client_id: client.clientId, redirect_uri: watchRedirect, response_type: 'code',
    scope: 'openid ' + scope, access_type: 'offline', prompt: 'consent select_account', state,
    code_challenge: challenge, code_challenge_method: 'S256' }).toString();
  return { kind: 'pending', authorizationUrl: url.href, state: { state, verifier, clientId: client.clientId, provider, connectionId } };
}

async function exchange(client: Client, params: Record<string, string>, signal: AbortSignal, fetch: typeof globalThis.fetch) {
  const response = await fetch(tokenEndpoint, { method: 'POST', redirect: 'error', signal,
    body: new URLSearchParams({ ...params, client_id: client.clientId, ...(client.clientSecret && { client_secret: client.clientSecret }) }) });
  const result = await readJson(response);
  if (!response.ok) throw new Error(result.error === 'invalid_grant' ? 'Google authorization expired or was revoked. Connect the mailbox again.'
    : `Google could not authorize this request (HTTP ${response.status}).`);
  return {
    accessToken: string(result.access_token, 'Google access token'),
    ...(typeof result.refresh_token === 'string' && { refreshToken: result.refresh_token }),
    ...(typeof result.expires_in === 'number' && { expiresAt: Date.now() + result.expires_in * 1_000 }),
  };
}

function authorizationCode(call: Extract<VarinCredentialAuthenticationCall, { kind: 'complete' }>, client: Client) {
  const original = record(call.state) as JsonObject;
  const url = new URL(call.redirect), target = new URL(watchRedirect);
  if (url.origin !== target.origin || url.pathname !== target.pathname || url.username || url.password || url.hash
    || original.clientId !== client.clientId || original.provider !== call.provider || original.connectionId !== call.connectionId
    || !equals(url.searchParams.get('state') ?? '', string(original.state, 'Authorization state')))
    throw new Error('Paste the complete callback URL from this Google authorization attempt.');
  if (url.searchParams.has('error')) throw new Error('Google sign-in was cancelled or declined.');
  return { code: string(url.searchParams.get('code'), 'Authorization code'), verifier: string(original.verifier, 'PKCE verifier') };
}

export async function authenticateGoogle(client: Client, request: VarinCredentialAuthenticationCall, signal: AbortSignal,
  fetch: typeof globalThis.fetch = globalThis.fetch, scope = gmailReadOnly): Promise<VarinCredentialAuthenticationResult> {
  if (request.kind === 'begin') return beginGoogle(client, request.provider, request.connectionId, scope);
  if (request.kind === 'refresh') {
    const original = request.token;
    const newToken = await exchange(client, { grant_type: 'refresh_token', refresh_token: string(original.refreshToken, 'Google refresh token') }, signal, fetch);
    return { kind: 'token', token: { ...original, ...newToken } };
  }
  const { code, verifier } = authorizationCode(request, client);
  const newToken = await exchange(client, { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: watchRedirect }, signal, fetch);
  if (!newToken.refreshToken) throw new Error('Google did not grant offline access. Reconnect and allow the requested access.');
  const whoami = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${newToken.accessToken}` }, redirect: 'error', signal });
  if (!whoami.ok) throw new Error('Google could not identify the authorized account.');
  const accountId = string((await readJson(whoami)).sub, 'Google account identity');
  const token: Token = { kind: 'oauth', provider: request.provider, accountId, ...newToken };
  return { kind: 'token', token };
}
