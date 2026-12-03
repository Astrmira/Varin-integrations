import { digest } from './connected-http.js';
import { string } from './host.js';

export function connectionKey(...parts: string[]) {
  return 'bot:' + digest(parts);
}

export function serviceBase(value: unknown, label: string) {
  const url = new URL(string(value, label));
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
    throw new Error(`${label} requires HTTPS or a local loopback HTTP address.`);
  return url.href.replace(/\/$/, '');
}

export function callbackPort(value: unknown) {
  const port = Number(string(value, 'Local callback port'));
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('Enter a local TCP port from 1 to 65535.');
  return port;
}
