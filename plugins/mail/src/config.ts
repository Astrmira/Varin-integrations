import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { connectionKey } from '../../../shared/bot-configuration.js';
import { string } from '../../../shared/host.js';

export type Endpoint = { host: string; port: number; secure: boolean; user: string; password: string };
export type MailConfig = { from: string; imap: Endpoint; smtp?: Endpoint; folder: string };

export function address(value: unknown) {
  const email = string(value, 'Email address').trim();
  if (!/^[^\s@<>,;:"()\\[\]]+@[^\s@<>,;:"()\\[\]]+$/.test(email)) throw new Error('Enter a single email address.');
  return email;
}

function host(value: unknown) {
  const name = string(value, 'Server hostname').trim().replace(/^\[|\]$/g, '');
  if (isIP(name)) return name;
  if (/[/?#@:\\%\s]/.test(name)) throw new Error('Enter a server hostname without a scheme or port.');
  const domain = domainToASCII(name).toLowerCase();
  if (!domain || !/^[a-z0-9.-]+$/.test(domain)) throw new Error('Enter a valid server hostname.');
  return domain;
}

function endpoint(value: Record<string, unknown>, protocol: 'imap' | 'smtp', fallbackUser: string, fallbackPassword?: string): Endpoint {
  const mode = value[protocol + 'Tls'];
  if (mode !== 'tls' && mode !== 'starttls') throw new Error('Choose TLS or STARTTLS.');
  const raw = value[protocol + 'Port'];
  const port = raw === '' || raw === undefined ? protocol === 'imap' ? mode === 'tls' ? 993 : 143 : mode === 'tls' ? 465 : 587 : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Enter a TCP port from 1 to 65535.');
  const user = value[protocol + 'User'], password = value[protocol + 'Password'];
  return { host: host(value[protocol + 'Host']), port, secure: mode === 'tls',
    user: typeof user === 'string' && user.trim() ? user.trim() : fallbackUser,
    password: typeof password === 'string' && password ? password : string(fallbackPassword, 'Email password or app password') };
}

export function configure(raw: Record<string, unknown>): MailConfig {
  const from = address(raw.from);
  const imap = endpoint(raw, 'imap', from);
  const smtp = typeof raw.smtpHost === 'string' && raw.smtpHost.trim() ? endpoint(raw, 'smtp', imap.user, imap.password) : undefined;
  const folder = typeof raw.folder === 'string' && raw.folder.trim() ? raw.folder.trim() : 'INBOX';
  return { from, imap, ...(smtp && { smtp }), folder: folder.toUpperCase() === 'INBOX' ? 'INBOX' : folder };
}

export const mailboxKey = ({ imap, folder }: MailConfig) => connectionKey(imap.host, String(imap.port), imap.user, folder);
