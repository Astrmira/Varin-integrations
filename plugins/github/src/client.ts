import { setTimeout as delay } from 'node:timers/promises';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { EventSink } from '../../../shared/event-source.js';
import { ConnectedHttp, HttpFailure, digest, objects } from '../../../shared/connected-http.js';
import { fields, providerTime } from '../../../shared/provider-network.js';
import { string } from '../../../shared/host.js';
import { prepareDispatch } from '../../../shared/message-delivery.js';
import type { WriteReceipts } from '../../../shared/write-receipts.js';

export type Config = { token: string; repo: string; repositoryId?: string; userId?: string };
const resultMarker = '\n\n<!-- varin:task-result -->';

export function repoName(value: unknown) {
  const raw = string(value, 'GitHub repository').trim();
  const name = raw.replace(/^https:\/\/github\.com\//i, '').replace(/\/$/, '');
  if (!/^[\w-]+\/[\w.-]+$/.test(name) || name.split('/').some(part => part === '.' || part === '..'))
    throw new Error('Enter a GitHub repository as owner/repository.');
  return name;
}

export function numberOf(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('Use a GitHub issue or pull request number.');
  return value;
}

function item(raw: Record<string, unknown>) {
  const id = numberOf(raw.number), state = raw.state === 'closed' ? 'closed' : 'open';
  return { number: id, title: string(raw.title, 'GitHub issue title'), state, kind: raw.pull_request ? 'pull_request' : 'issue',
    url: string(raw.html_url, 'GitHub discussion URL'), updatedAt: typeof raw.updated_at === 'string' ? raw.updated_at : null,
    author: typeof fields(raw.user).login === 'string' ? String(fields(raw.user).login) : null,
    labels: Array.isArray(raw.labels) ? raw.labels.flatMap(value => typeof fields(value).name === 'string' ? [String(fields(value).name)] : []) : [],
    assignees: objects(raw.assignees).flatMap(value => typeof value.login === 'string' ? [value.login] : []),
    commentCount: typeof raw.comments === 'number' ? raw.comments : 0, stateReason: typeof raw.state_reason === 'string' ? raw.state_reason : null };
}

function issueVersion(raw: Record<string, unknown>) {
  const { updatedAt, commentCount, ...fields } = item(raw);
  return digest([fields, raw.body ?? null, raw.milestone ?? null, raw.locked ?? null]);
}

function commentVersion(raw: Record<string, unknown>) {
  return digest([raw.id, providerTime(raw.updated_at), raw.body, fields(raw.user).id]);
}

export class GitHub {
  readonly base: string;
  constructor(readonly config: Config, readonly http = new ConnectedHttp('GitHub', 'https://api.github.com/', config.token,
    { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }), readonly receipts?: WriteReceipts) {
    this.base = 'repos/' + repoName(config.repo).split('/').map(encodeURIComponent).join('/');
  }

  async repository(signal: AbortSignal) {
    const row = await this.http.json(this.base, signal);
    if (!Number.isSafeInteger(row.id)) throw new Error('GitHub did not identify this repository.');
    return { id: String(row.id), repository: repoName(row.full_name), description: typeof row.description === 'string' ? row.description : '',
      defaultBranch: string(row.default_branch, 'Default Git branch'), url: string(row.html_url, 'GitHub repository URL') };
  }

  async identity(signal: AbortSignal) {
    const row = await this.http.json('user', signal);
    if (!Number.isSafeInteger(row.id)) throw new Error('GitHub did not identify this account.');
    return String(row.id);
  }

  async #page(path: string, signal: AbortSignal) {
    const response = await this.http.request(path, signal);
    const next = response.headers.get('link')?.match(/<([^>]+)>\s*;\s*rel="next"/)?.[1];
    if (next) {
      const url = new URL(next);
      const canonical = (pathname: string) => this.config.repositoryId && pathname.startsWith('/repositories/' + this.config.repositoryId + '/')
        ? '/' + this.base + pathname.slice(('/repositories/' + this.config.repositoryId).length) : pathname;
      if (url.origin !== 'https://api.github.com' || canonical(url.pathname) !== canonical(new URL(path, 'https://api.github.com/').pathname))
        throw new Error('GitHub returned an unexpected page for this repository.');
    }
    return { values: objects(await response.json()), next };
  }

  #nextPage(next: string | undefined) {
    if (!next) return null;
    return Number(new URL(next).searchParams.get('page')) || null;
  }

  async list(state: string, page: number, signal: AbortSignal) {
    const results = await this.#page(this.base + '/issues?' + new URLSearchParams({ state, page: String(page), per_page: '50' }), signal);
    return { items: results.values.map(item), nextPage: this.#nextPage(results.next) };
  }

  async read(number: number, page: number, signal: AbortSignal) {
    const path = this.base + '/issues/' + number;
    const [row, comments] = await Promise.all([this.http.json(path, signal), this.#page(path + '/comments?per_page=50&page=' + page, signal)]);
    const summary = item(row);
    const pull = summary.kind === 'pull_request' ? await this.http.json(this.base + '/pulls/' + number, signal) : undefined;
    return { ...summary, body: typeof row.body === 'string' ? row.body : '',
      comments: comments.values.map(value => ({ author: typeof fields(value.user).login === 'string' ? String(fields(value.user).login) : null,
        body: typeof value.body === 'string' ? value.body : '', url: typeof value.html_url === 'string' ? value.html_url : null })),
      nextCommentsPage: this.#nextPage(comments.next),
      ...(pull && { pullRequest: { merged: pull.merged === true, draft: pull.draft === true,
        head: String(fields(pull.head).sha ?? ''), base: String(fields(pull.base).ref ?? '') } }) };
  }

  async pullFiles(number: number, page: number, signal: AbortSignal) {
    const result = await this.#page(this.base + '/pulls/' + number + '/files?per_page=50&page=' + page, signal);
    return { files: result.values.map(value => ({ path: string(value.filename, 'Changed file'), status: String(value.status ?? ''),
      additions: Number(value.additions) || 0, deletions: Number(value.deletions) || 0, url: String(value.blob_url ?? '') })),
      nextPage: this.#nextPage(result.next) };
  }

  async create(title: string, body: string, signal: AbortSignal) {
    return item(await this.http.json(this.base + '/issues', signal, { method: 'POST', body: { title, body } }));
  }

  async comment(number: number, text: string, signal: AbortSignal, operationId?: string): Promise<{ number: number; url: string; receiptStored?: boolean }> {
    const write = () => this.#writeComment(number, text, signal, operationId);
    return this.receipts && operationId ? this.receipts.during(String(number), write) : write();
  }

  async #writeComment(number: number, text: string, signal: AbortSignal, operationId?: string) {
    const before = this.receipts && operationId
      ? await prepareDispatch(async () => {
        const parent = await this.http.json(this.base + '/issues/' + number, signal);
        return { version: issueVersion(parent), updatedAt: providerTime(parent.updated_at) };
      }) : undefined;
    const response = await this.http.json(this.base + '/issues/' + number + '/comments', signal,
      { method: 'POST', body: { body: text + resultMarker } });
    const url = string(response.html_url, 'GitHub comment URL');
    if (this.receipts && operationId && before && Number.isSafeInteger(response.id)) {
      // A receipt storage failure does not undo the confirmed provider write.
      try { await this.receipts.save(commentVersion(response), { operationId, parentVersion: before.version,
        parentUpdatedAt: before.updatedAt, commentUpdatedAt: providerTime(response.updated_at) }); }
      catch { return { number, url, receiptStored: false }; }
    }
    return { number, url };
  }

  #issueNumber(raw: unknown) {
    const url = new URL(string(raw, 'GitHub comment issue link'));
    const number = Number(url.pathname.split('/').at(-1));
    const aliases = ['/' + this.base + '/issues/' + number,
      ...(this.config.repositoryId ? ['/repositories/' + this.config.repositoryId + '/issues/' + number] : [])];
    if (url.origin !== 'https://api.github.com' || !aliases.includes(url.pathname)) throw new Error('GitHub returned a comment for a different repository.');
    return numberOf(number);
  }

  async watch(initial: string | null, connectionId: string, owner: EventSink, signal: AbortSignal) {
    let cursor = initial;
    if (!cursor) {
      const fromMs = Date.now();
      cursor = (await owner.submit({ expectedCursor: null, nextCursor: String(Math.floor(fromMs / 1000) * 1000),
        coverage: { kind: 'from', fromMs }, events: [] })).cursor;
    } else cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [] })).cursor;
    while (!signal.aborted) {
      const start = Number(cursor), through = Math.floor(Date.now() / 1000) * 1000;
      // GitHub timestamps are second-precision and since is exclusive. Keep the boundary second.
      const since = new Date(start - 1000).toISOString();
      const issues = new Map<number, Record<string, unknown>>();
      const own = new Map<number, Array<{ version: string; updatedAt: number }>>();
      const discussed = new Set<string>();
      try {
        let next: string | undefined = this.base + '/issues/comments?' + new URLSearchParams({
          sort: 'updated', direction: 'asc', since,
        });
        while (next) {
          const batch = await this.#page(next, signal);
          const events: VarinIncomingEvent[] = [];
          for (const comment of batch.values) {
            const occurredAtMs = providerTime(comment.updated_at);
            if (occurredAtMs < start || occurredAtMs > through) continue;
            const number = this.#issueNumber(comment.issue_url), revision = commentVersion(comment);
            const receipt = typeof comment.body === 'string' && comment.body.endsWith(resultMarker)
              ? await this.receipts?.find(revision, String(number)) : undefined;
            if (typeof receipt?.parentVersion === 'string' && typeof receipt.parentUpdatedAt === 'number'
              && receipt.parentUpdatedAt < start && receipt.commentUpdatedAt === occurredAtMs) {
              const versions = own.get(number) ?? [];
              versions.push({ version: receipt.parentVersion, updatedAt: occurredAtMs });
              own.set(number, versions);
            }
            let parent = issues.get(number);
            if (!parent) {
              parent = await this.http.json(this.base + '/issues/' + number, signal);
              issues.set(number, parent);
            }
            const current = item(parent), author = fields(comment.user).login;
            const attributes = { repository: this.config.repo, kind: current.kind, number, state: current.state };
            const rawBody = typeof comment.body === 'string' ? comment.body : '';
            const operationId = typeof receipt?.operationId === 'string' ? receipt.operationId : undefined;
            const body = operationId ? rawBody.slice(0, -resultMarker.length) : rawBody;
            const url = string(comment.html_url, 'GitHub comment URL');
            const version = issueVersion(parent);
            if (!operationId) discussed.add(digest([number, occurredAtMs, version]));
            events.push({ eventId: digest(['comment', revision, attributes, author, url, version]), objectId: String(parent.id), revision, occurredAtMs,
              ...(typeof author === 'string' && { senderId: author }),
              ...(operationId && { echoOf: { operationId } }), attributes,
              content: { data: { ...attributes, change: 'comment', connectionId, url, commentId: String(comment.id),
                issue: { url: current.url, title: current.title, body: typeof parent.body === 'string' ? parent.body : '',
                  labels: current.labels, assignees: current.assignees }, replyTarget: { number } },
                parts: [{ kind: 'text', text: body || 'A GitHub comment changed.' }] } });
          }
          if (events.length) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events })).cursor;
          next = batch.next;
        }
        next = this.base + '/issues?' + new URLSearchParams({ state: 'all', sort: 'updated', direction: 'desc', since });
        while (next) {
          const batch = await this.#page(next, signal);
          const events: VarinIncomingEvent[] = [];
          for (const value of batch.values) {
            const occurredAtMs = providerTime(value.updated_at);
            if (occurredAtMs < start || occurredAtMs > through) continue;
            const current = item(value), attributes = { repository: this.config.repo, kind: current.kind, number: current.number, state: current.state };
            const version = issueVersion(value);
            // GitHub can report the same change in both feeds. The comment
            // already carries this issue snapshot. An echoed comment can only
            // cover unchanged issue content verified against the write receipt.
            if (discussed.has(digest([current.number, occurredAtMs, version])) ||
              own.get(current.number)?.some(entry => entry.updatedAt === occurredAtMs && entry.version === version)) continue;
            const body = typeof value.body === 'string' ? value.body : '';
            events.push({
              eventId: digest([value.id, current, body]), objectId: String(value.id), revision: String(value.updated_at), occurredAtMs,
              ...(current.author && { senderId: current.author }), attributes,
              content: { data: { ...attributes, connectionId, url: current.url, updatedAt: current.updatedAt, replyTarget: { number: current.number } },
                parts: [{ kind: 'text', text: [current.title, body].filter(Boolean).join('\n\n') }] },
            });
          }
          if (events.length) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events })).cursor;
          next = batch.next;
        }
      } catch (error) {
        if (!(error instanceof HttpFailure) || !error.retryAt) throw error;
        await delay(Math.max(0, error.retryAt - Date.now()), undefined, { signal });
        continue;
      }
      if (through > start) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: String(through), events: [] })).cursor;
      await delay(30_000, undefined, { signal });
    }
  }
}
