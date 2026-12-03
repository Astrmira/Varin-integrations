import { setTimeout as delay } from 'node:timers/promises';
import type { VarinIncomingEvent } from '@varin/extension-sdk';
import type { EventSink } from '../../../shared/enterprise-host.js';
import { ConnectedHttp, HttpFailure, digest, objects } from '../../../shared/connected-http.js';
import { fields, providerTime } from '../../../shared/provider-network.js';
import { string } from '../../../shared/host.js';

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

export class GitHub {
  readonly base: string;
  constructor(readonly config: Config, readonly http = new ConnectedHttp('GitHub', 'https://api.github.com/', config.token,
    { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' })) {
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

  async comment(number: number, text: string, signal: AbortSignal) {
    const response = await this.http.json(this.base + '/issues/' + number + '/comments', signal,
      { method: 'POST', body: { body: text + resultMarker } });
    return { number, url: string(response.html_url, 'GitHub comment URL') };
  }

  async #isOwnComment(number: number, updated: string, occurredAtMs: number, signal: AbortSignal) {
    let next: string | undefined = this.base + '/issues/' + number + '/comments?' + new URLSearchParams({
      since: new Date(occurredAtMs - 1000).toISOString(), per_page: '100',
    });
    let latest: Record<string, unknown> | undefined;
    while (next) {
      const page = await this.#page(next, signal);
      for (const comment of page.values) {
        if (comment.updated_at === updated && (!latest || Number(comment.id) > Number(latest.id))) latest = comment;
      }
      next = page.next;
    }
    return !!latest && String(fields(latest.user).id) === this.config.userId
      && typeof latest.body === 'string' && latest.body.trimEnd().endsWith(resultMarker);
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
      let next: string | undefined = this.base + '/issues?' + new URLSearchParams({ state: 'all', sort: 'updated', direction: 'desc',
        per_page: '100', since: new Date(start - 1000).toISOString() });
      try {
        while (next) {
          const batch = await this.#page(next, signal);
          const events: VarinIncomingEvent[] = [];
          for (const value of batch.values) {
            const occurredAtMs = providerTime(value.updated_at);
            if (occurredAtMs < start || occurredAtMs > through) continue;
            const current = item(value), attributes = { repository: this.config.repo, kind: current.kind, number: current.number, state: current.state };
            if (current.commentCount && current.updatedAt && await this.#isOwnComment(current.number, current.updatedAt, occurredAtMs, signal)) continue;
            const body = typeof value.body === 'string' ? value.body : '';
            events.push({
              eventId: digest([value.id, current, body]), objectId: String(value.id), revision: String(value.updated_at), occurredAtMs,
              ...(current.author && { senderId: current.author }), attributes,
              content: { data: { ...attributes, connectionId, url: current.url, updatedAt: current.updatedAt, replyTarget: { number: current.number } },
                parts: [{ kind: 'text', text: [current.title, body].filter(Boolean).join('\n\n') }] },
            });
          }
          for (const event of events) cursor = (await owner.submit({ expectedCursor: cursor, nextCursor: cursor, events: [event] })).cursor;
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
