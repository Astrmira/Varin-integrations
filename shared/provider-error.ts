export const rejectedHttpStatus = (status: number) => status >= 400 && status < 500 && status !== 408;

export class ProviderFailure extends Error {
  constructor(message: string, readonly status: number, readonly code?: number | string,
    readonly rejected = rejectedHttpStatus(status), readonly retryAfter?: number) { super(message); }
}

export function retryDelay(value: string | number | null | undefined, now = Date.now()) {
  if (value === undefined || value === null) return undefined;
  const ms = typeof value === 'number' || /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

export function tokenExpiresAt(seconds: unknown) {
  const lifetime = Number(seconds);
  return Date.now() + (Number.isFinite(lifetime) && lifetime > 0 ? (lifetime - Math.min(30, lifetime / 2)) * 1000 : 0);
}

class DispatchPreparationFailure extends Error {}
export const dispatchPreparationCause = (error: unknown) => error instanceof DispatchPreparationFailure ? error.cause ?? error : undefined;

/** Credential refresh or another preparatory step can fail immediately before dispatch. */
export async function prepareDispatch<T>(prepare: () => T | Promise<T>): Promise<T> {
  try { return await prepare(); }
  catch (cause) { throw new DispatchPreparationFailure('The provider request could not be prepared.', { cause }); }
}
