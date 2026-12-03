import { createServer, type IncomingMessage } from 'node:http';
import { once } from 'node:events';
import type { VarinEventReceiveRequest } from '@varin/extension-contract';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { EventSink } from './enterprise-host.js';

type Result = { status: number; body?: string };
export class WebhookError extends Error {
  constructor(readonly status: number) { super(`Webhook request rejected (${status}).`); }
}

export function webhookJson(raw: Buffer): unknown {
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw new WebhookError(400); }
}

async function body(message: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  // Leave the response writable if the upstream sends a payload over its documented limit.
  for await (const chunk of message.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new WebhookError(413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function runWebhook(port: number, limit: number, request: VarinEventReceiveRequest, owner: EventSink, signal: AbortSignal,
  handler: {
    challenge?(query: URLSearchParams): Result;
    events(headers: IncomingMessage['headers'], raw: Buffer): Promise<VarinIncomingEvent[]>;
  }) {
  signal.throwIfAborted();
  let cursor = request.cursor;
  let submissions = Promise.resolve();
  const done = Promise.withResolvers<void>();
  const server = createServer(async (incoming, outgoing) => {
    let result: Result;
    try {
      const url = new URL(incoming.url ?? '/', 'http://localhost');
      if (url.pathname !== '/webhook') result = { status: 404 };
      else if (incoming.method === 'GET' && handler.challenge) result = handler.challenge(url.searchParams);
      else if (incoming.method !== 'POST') result = { status: 405 };
      else {
        await ready;
        signal.throwIfAborted();
        const events = await handler.events(incoming.headers, await body(incoming, limit));
        if (events.length) {
          const submit = submissions.then(async () => {
            signal.throwIfAborted();
            cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: events.at(-1)!.eventId, events })).cursor;
          });
          submissions = submit.catch(() => {});
          await submit;
        }
        result = { status: 200 };
      }
    } catch (error) { result = { status: error instanceof WebhookError ? error.status : 503 }; }
    if (!outgoing.destroyed) {
      outgoing.writeHead(result.status, { 'Content-Type': 'text/plain; charset=utf-8', ...(result.status === 413 && { Connection: 'close' }) });
      outgoing.end(result.body);
    }
  });
  const ready = once(server, 'listening', { signal }).then(async () => {
    cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, coverage: { kind: 'from', fromMs: Date.now() }, events: [] })).cursor;
  });
  void ready.catch(error => done.reject(error));
  const stop = () => { server.closeAllConnections(); done.resolve(); };
  server.once('error', done.reject);
  signal.addEventListener('abort', stop, { once: true });
  try {
    server.listen({ port, host: '127.0.0.1', signal });
    await done.promise;
  } finally {
    signal.removeEventListener('abort', stop);
    if (server.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await submissions;
  }
}
