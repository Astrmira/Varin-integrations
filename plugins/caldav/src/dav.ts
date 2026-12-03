import { XMLParser } from 'fast-xml-parser';
import { fields } from '../../../shared/provider-network.js';
import { serviceBase } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';
import { ProviderFailure } from '../../../shared/provider-error.js';

export type Config = { base: string; user: string; password: string; home?: string; calendar?: string };
const xml = new XMLParser({ removeNSPrefix: true, parseTagValue: false, trimValues: false });
const list = (value: unknown) => Array.isArray(value) ? value : value === undefined ? [] : [value];
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
export const escapeXml = (value: string) => value.replace(/[<>&"']/g, char =>
  ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]!);
export const DAV = 'xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"';
export const document = (root: string, content: string) => '<?xml version="1.0" encoding="UTF-8"?>' + '<' + root + ' ' + DAV + '>' + content + '</' + root + '>';

export function config(raw: Record<string, unknown>): Config {
  return { base: serviceBase(raw.url, 'CalDAV server URL'), user: string(raw.user, 'CalDAV username').trim(),
    password: string(raw.password, 'CalDAV password'), ...(typeof raw.calendar === 'string' && raw.calendar.trim() && { calendar: raw.calendar.trim() }) };
}

function parse(source: string) {
  // DAV needs predefined XML escapes but has no DTD. Avoid parsing server-supplied entity definitions.
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('The CalDAV server returned a document with an unsupported DTD.');
  return fields(xml.parse(source));
}

export class DavError extends ProviderFailure {
  constructor(status: number, readonly invalidToken = false) {
    super(status === 412 ? 'The calendar event changed on the server. Read it again before editing.' : 'CalDAV request failed (HTTP ' + status + ').', status);
  }
}

export class Dav {
  constructor(readonly config: Config, readonly fetcher: typeof fetch = fetch) {}

  url(value: string, relative = this.config.base) {
    const base = new URL(this.config.base), url = new URL(value, relative);
    const apple = base.hostname === 'caldav.icloud.com' && /^p\d+-caldav\.icloud\.com$/.test(url.hostname) && url.protocol === 'https:' && !url.port;
    if (url.username || url.password || url.hash || (url.origin !== base.origin && !apple))
      throw new Error('The CalDAV server referred to a different server. Enter the resolved server address.');
    return url.href;
  }

  async request(path: string, method: string, signal: AbortSignal, body?: string, headers: Record<string, string> = {}) {
    let url = this.url(path);
    for (let redirects = 0; ; redirects++) {
      const response = await this.fetcher(url, { method, body, signal, redirect: 'manual', headers: {
        Authorization: 'Basic ' + Buffer.from(this.config.user + ':' + this.config.password).toString('base64'),
        ...headers,
      } });
      if ([301, 302, 307, 308].includes(response.status) && method === 'PROPFIND') {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || redirects === 20) throw new DavError(response.status);
        const target = this.url(location, url);
        if (url === target) throw new Error('The CalDAV server redirected to the same URL.');
        // Follow discovery redirects, including the iCloud account shard. Address writes explicitly.
        url = target;
        continue;
      }
      return this.#check(response, url);
    }
  }

  async #check(response: Response, url: string) {
    if (!response.ok) {
      const invalid = response.status === 403 && /<(?:[\w-]+:)?valid-sync-token(?:[\s/>])/i.test(await response.text());
      if (!response.bodyUsed) await response.body?.cancel();
      throw new DavError(response.status, invalid);
    }
    return { response, url };
  }

  async report(path: string, method: 'PROPFIND' | 'REPORT', body: string, signal: AbortSignal, depth = '0') {
    const { response, url } = await this.request(path, method, signal, body, { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' });
    const root = fields(parse(await response.text()).multistatus);
    const entries = list(root.response).map(fields).flatMap(item => {
      const href = text(item.href);
      if (!href) return [];
      const properties = Object.assign({}, ...list(item.propstat).map(fields).filter(row => /^HTTP\/\S+\s+2\d\d\b/.test(text(row.status))).map(row => fields(row.prop))) as Record<string, unknown>;
      return [{ url: this.url(href, url), status: text(item.status), properties }];
    });
    return { entries, syncToken: text(root['sync-token']) };
  }

  async props(path: string, props: string, signal: AbortSignal, depth = '0') {
    return (await this.report(path, 'PROPFIND', document('D:propfind', '<D:prop>' + props + '</D:prop>'), signal, depth)).entries;
  }

  async discover(signal: AbortSignal) {
    const base = new URL(this.config.base);
    const initial = base.pathname === '/' ? this.url('/.well-known/caldav') : base.href;
    let start;
    try { start = (await this.props(initial, '<D:current-user-principal/><C:calendar-home-set/><D:resourcetype/>', signal))[0]; }
    catch (error) {
      if (!(error instanceof DavError) || error.status !== 404 || initial === base.href) throw error;
      start = (await this.props(base.href, '<D:current-user-principal/><C:calendar-home-set/><D:resourcetype/>', signal))[0];
    }
    if (!start) throw new Error('The server did not provide a CalDAV principal.');
    if ('calendar' in fields(start.properties.resourcetype)) return { home: start.url, direct: true };
    const href = text(fields(start.properties['calendar-home-set']).href);
    if (href) return { home: this.url(href, start.url), direct: false };
    const principal = this.url(string(fields(start.properties['current-user-principal']).href, 'CalDAV principal'), start.url);
    const result = (await this.props(principal, '<C:calendar-home-set/>', signal))[0];
    return { home: this.url(string(fields(result?.properties['calendar-home-set']).href, 'Calendar home'), principal), direct: false };
  }

  async calendars(signal: AbortSignal) {
    const home = this.config.home ?? (await this.discover(signal)).home;
    const entries = await this.props(home, '<D:displayname/><D:resourcetype/><D:sync-token/><D:supported-report-set/><C:supported-calendar-component-set/>', signal, '1');
    return entries.filter(row => 'calendar' in fields(row.properties.resourcetype)).map(row => ({
      calendar: row.url, name: text(row.properties.displayname) || new URL(row.url).pathname,
      syncToken: text(row.properties['sync-token']),
    }));
  }
}
