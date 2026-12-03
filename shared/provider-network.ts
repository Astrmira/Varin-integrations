import { readJson, record, safeFilename } from './host.js';
import { ProviderFailure, rejectedHttpStatus } from './provider-error.js';
import type { VarinEventFile } from '@varin/extension-sdk';

export function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function trustedUrl(value: string, scheme: 'https:' | 'wss:', domains: string[]) {
  const url = new URL(value.startsWith('//') ? `${scheme}${value}` : value);
  if (url.protocol !== scheme || url.username || url.password || url.port ||
    !domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) {
    throw new Error('The provider returned an unexpected network address.');
  }
  return url;
}

export function attachmentUrl(value: unknown, provider: string, domains: string[]) {
  try {
    if (typeof value !== 'string') throw new Error();
    return trustedUrl(value, 'https:', domains);
  } catch {
    throw new ProviderFailure(`${provider} returned an invalid original attachment address.`, 422);
  }
}

export async function apiJson(provider: string, response: Response) {
  if (response.status >= 500) throw new ProviderFailure(`${provider} is temporarily unavailable.`, response.status);
  const body = await readJson(response).catch(error => {
    if (!response.ok) throw new ProviderFailure(`${provider} rejected the request.`, response.status);
    throw error;
  });
  const code = body.code ?? body.errcode;
  if (!response.ok || (typeof body.errcode === 'number' && body.errcode !== 0)) {
    const reason = response.status === 401 ? 'Check the configured app credential.'
      : response.status === 403 ? 'Check the bot permissions and its access to the destination.' : 'The provider declined the request.';
    throw new ProviderFailure(`${provider}: ${reason}`, response.status, typeof code === 'string' || typeof code === 'number' ? code : undefined,
      rejectedHttpStatus(response.status) || response.ok);
  }
  return body;
}

export const jsonBody = (body: Record<string, unknown>, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'error',
});

export function providerTime(value: unknown) {
  const numeric = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined;
  const milliseconds = numeric === undefined ? typeof value === 'string' ? Date.parse(value) : NaN : numeric < 100_000_000_000 ? numeric * 1000 : numeric;
  return Number.isSafeInteger(milliseconds) && milliseconds > 0 ? milliseconds : 0;
}

export function eventFile(id: string, name: unknown, mime: unknown, bytes: Buffer, fallback: string): VarinEventFile {
  const type = typeof mime === 'string' ? mime.split(';')[0]?.trim() : undefined;
  return { fileId: id, filename: safeFilename(name, fallback), mimeType: type && /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(type) ? type : 'application/octet-stream',
    bytesBase64: bytes.toString('base64') };
}

export function responseFilename(response: Response) {
  const disposition = response.headers.get('content-disposition') ?? '';
  const utf = disposition.match(/filename\*=utf-8'[^']*'([^;]+)/i)?.[1];
  if (utf) { try { return decodeURIComponent(utf.trim()); } catch {} }
  return disposition.match(/filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i)?.slice(1).find(Boolean);
}

export async function downloadFile(provider: string, url: URL, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const response = await fetcher(url, { signal, redirect: 'error' });
  if (!response.ok) throw new ProviderFailure(`${provider} could not provide the original attachment.`, response.status);
  return { bytes: Buffer.from(await response.arrayBuffer()), filename: responseFilename(response), mime: response.headers.get('content-type') };
}

export async function collectFiles(files: VarinEventFile[], notes: Array<{ kind: 'text'; text: string }>, fallback: string, read: () => Promise<VarinEventFile>) {
  try { files.push(await read()); }
  catch (error) {
    if (!(error instanceof ProviderFailure) || !error.rejected || error.status === 401 || error.status === 429) throw error;
    notes.push({ kind: 'text', text: `The original ${fallback} is unavailable. ${error.message}` });
  }
}

export async function withSocket(url: URL, signal: AbortSignal, onFrame: (value: Record<string, unknown>, session: SocketSession) => void,
  opened: (session: SocketSession) => void = () => {}) {
  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const result = Promise.withResolvers<void>();
  const stop = new AbortController();
  const session: SocketSession = {
    signal: stop.signal,
    send(frame) {
      if (socket.readyState !== WebSocket.OPEN) throw new ProviderFailure('The provider connection is offline. The result is in Varin.', 409);
      socket.send(JSON.stringify(frame));
    },
    close(error) {
      if (stop.signal.aborted) return;
      stop.abort(error);
      if (socket.readyState !== WebSocket.CLOSED) socket.close();
      if (error) result.reject(error);
      else result.resolve();
    },
  };
  const cancel = () => session.close();
  const alarm = setTimeout(() => session.close(new Error('The provider socket did not open.')), 30_000);
  signal.addEventListener('abort', cancel, { once: true });
  socket.addEventListener('open', () => {
    clearTimeout(alarm);
    try { opened(session); } catch (error) { session.close(error); }
  });
  socket.addEventListener('message', event => {
    if (session.signal.aborted) return;
    try {
      const payload = event.data instanceof ArrayBuffer ? Buffer.from(event.data).toString('utf8') : String(event.data);
      onFrame(record(JSON.parse(payload)), session);
    }
    catch (error) { session.close(error); }
  });
  socket.addEventListener('error', () => session.close(new Error('The provider socket failed. Check the connection settings and Host network.')));
  socket.addEventListener('close', ({ code }) => session.close(new SocketClosed(code)));
  try {
    if (signal.aborted) cancel();
    await result.promise;
  } finally {
    clearTimeout(alarm);
    signal.removeEventListener('abort', cancel);
  }
}

export interface SocketSession {
  signal: AbortSignal;
  send(frame: Record<string, unknown>): void;
  close(error?: unknown): void;
}

export class SocketClosed extends Error {
  constructor(readonly code: number) { super(`Provider closed the socket (code ${code}).`); }
}
