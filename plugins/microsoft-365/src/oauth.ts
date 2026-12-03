import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { VarinCredentialAuthenticationCall, VarinCredentialAuthenticationResult, VarinCredentialValue } from '@varin/extension-contract';
import { calendarRange } from '../../../shared/calendar-time.js';
import { readJson, record, string } from '../../../shared/host.js';
import { drivePath } from './drive.js';

export type App = { clientId: string; tenant: string; mail: boolean; calendar: boolean; range?: { start: string; end: string }; driveFolder?: string };
export type Token = Extract<VarinCredentialValue, { kind: 'oauth' }>;
const redirect = 'http://localhost:53683/microsoft-365/callback';
const scopes = (app: App) => ['offline_access', 'https://graph.microsoft.com/User.Read',
  ...(app.mail ? ['https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/Mail.Send'] : []),
  ...(app.calendar ? ['https://graph.microsoft.com/Calendars.ReadWrite'] : []),
  ...(app.driveFolder ? ['https://graph.microsoft.com/Files.Read'] : [])].join(' ');

export function application(input: Record<string, unknown>): App {
  const clientId = string(input.clientId, 'Application ID').trim().toLowerCase();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(clientId)) throw new Error('Enter the Entra application (client) ID.');
  const tenant = typeof input.tenant === 'string' && input.tenant.trim() ? input.tenant.trim().toLowerCase() : 'common';
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(tenant)) throw new Error('Enter the Entra tenant ID or domain.');
  const filesOnly = input.product === 'drive';
  const mail = !filesOnly && input.product !== 'calendar', calendar = !filesOnly && input.product !== 'mail';
  const driveFolder = filesOnly || typeof input.driveFolder === 'string' && input.driveFolder.trim() ? drivePath(input.driveFolder) : undefined;
  const wantsRange = calendar && (input.start || input.end);
  const range = wantsRange ? calendarRange(input.start, input.end) : undefined;
  return { clientId, tenant, mail, calendar, ...(driveFolder && { driveFolder }),
    ...(range && { range: { start: range.from.date.toISOString(), end: range.until.date.toISOString() } }) };
}

const endpoint = (app: App) => 'https://login.microsoftonline.com/' + app.tenant + '/oauth2/v2.0/';
function equals(left: string, right: string) {
  const first = Buffer.from(left), second = Buffer.from(right);
  return first.length === second.length && timingSafeEqual(first, second);
}

export async function authenticate(app: App, call: VarinCredentialAuthenticationCall, signal: AbortSignal,
  fetcher: typeof fetch = fetch): Promise<VarinCredentialAuthenticationResult> {
  if (call.kind === 'begin') {
    const state = randomBytes(24).toString('base64url'), verifier = randomBytes(32).toString('base64url');
    const url = new URL(endpoint(app) + 'authorize');
    url.search = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirect, response_type: 'code', response_mode: 'query',
      scope: scopes(app), state, prompt: 'select_account', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
    return { kind: 'pending', authorizationUrl: url.href, state: { state, verifier, connectionId: call.connectionId } };
  }
  const form = new URLSearchParams({ client_id: app.clientId, scope: scopes(app) });
  if (call.kind === 'refresh') {
    form.set('grant_type', 'refresh_token');
    form.set('refresh_token', string(call.token.refreshToken, 'Microsoft refresh token'));
  } else {
    const state = record(call.state), callback = new URL(call.redirect), expected = new URL(redirect);
    if (callback.origin !== expected.origin || callback.pathname !== expected.pathname || callback.username || callback.password ||
      callback.hash || state.connectionId !== call.connectionId ||
      !equals(callback.searchParams.get('state') ?? '', string(state.state, 'Microsoft authorization state')))
      throw new Error('Paste the complete callback URL from this Microsoft sign-in.');
    if (callback.searchParams.has('error')) throw new Error('Microsoft sign-in was cancelled or declined.');
    form.set('grant_type', 'authorization_code');
    form.set('code', string(callback.searchParams.get('code'), 'Microsoft authorization code'));
    form.set('redirect_uri', redirect);
    form.set('code_verifier', string(state.verifier, 'PKCE verifier'));
  }
  const response = await fetcher(endpoint(app) + 'token', { method: 'POST', body: form, signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Microsoft declined authorization. Check the Entra app registration and tenant consent.');
  }
  const issued = await readJson(response);
  const accessToken = string(issued.access_token, 'Microsoft access token');
  const expiresAt = typeof issued.expires_in === 'number' ? Date.now() + issued.expires_in * 1000 : undefined;
  const refreshToken = typeof issued.refresh_token === 'string' ? issued.refresh_token : call.kind === 'refresh' ? call.token.refreshToken : undefined;
  if (!refreshToken) throw new Error('Microsoft did not grant offline access. Reauthorize this connection.');
  let accountId: string;
  if (call.kind === 'refresh') accountId = string(call.token.accountId, 'Microsoft account identity');
  else {
    const profile = await fetcher('https://graph.microsoft.com/v1.0/me?$select=id', { signal, redirect: 'error', headers: { Authorization: 'Bearer ' + accessToken } });
    if (!profile.ok) throw new Error('Microsoft Graph could not identify this account.');
    accountId = string((await readJson(profile)).id, 'Microsoft account identity');
  }
  return { kind: 'token', token: { kind: 'oauth', provider: call.provider, accountId, accessToken, refreshToken, ...(expiresAt && { expiresAt }) } };
}
