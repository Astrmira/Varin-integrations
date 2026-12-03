import { setTimeout as delay } from 'node:timers/promises';
import type { VarinIncomingEvent, eventReceiver } from '@varin/extension-sdk';

export type EventSink = ReturnType<typeof eventReceiver>;
type Baseline = { from?: number };
type Page<State> = { checkpoint: State; events: Iterable<VarinIncomingEvent> | AsyncIterable<VarinIncomingEvent>; more: boolean }
  | { reset: State & { from: number } };

export async function watchDelta<State extends Baseline>(initial: string | null, start: () => State, owner: EventSink, signal: AbortSignal,
  read: (state: State, cycleStarted: number) => Promise<Page<State>>,
  roll?: (checkpoint: State, previous: State, cycleStarted: number) => State | undefined) {
  let cursor = initial, state = initial ? JSON.parse(initial) as State : start();
  let ready = false, cycleStarted = Date.now();
  while (!signal.aborted) {
    const page = await read(state, cycleStarted);
    if ('reset' in page) {
      state = page.reset;
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: JSON.stringify(state), events: [],
        coverage: { kind: 'from', fromMs: state.from! } })).cursor;
      ready = true;
      cycleStarted = Date.now();
      continue;
    }
    const next = page.more ? undefined : roll?.(page.checkpoint, state, cycleStarted);
    const checkpoint = JSON.stringify(next ?? page.checkpoint);
    let batch: VarinIncomingEvent[] = [];
    for await (const event of page.events) {
      if (!event.files?.length) { batch.push(event); continue; }
      // Keep original files in separate submissions, so batching a provider
      // page does not multiply the memory and transport cost of attachments.
      if (batch.length) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: batch })).cursor;
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [event] })).cursor;
      batch = [];
    }
    if (!ready || cursor !== checkpoint || batch.length) {
      cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: checkpoint, events: batch,
        ...(!ready && state.from !== undefined && { coverage: { kind: 'from', fromMs: state.from } }) })).cursor;
      ready = true;
    }
    state = next ?? page.checkpoint;
    if (page.more) continue;
    if (!next) await delay(30_000, undefined, { signal });
    cycleStarted = Date.now();
  }
}
