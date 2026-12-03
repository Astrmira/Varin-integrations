import { createCipheriv, createDecipheriv, createHmac } from 'node:crypto';
import type { Bot } from './ilink.js';

function key(bot: Bot, purpose: 'encryption' | 'nonce') {
  return createHmac('sha256', bot.token).update(JSON.stringify(['varin.wechat.reply', purpose, bot.botId, bot.peerId])).digest();
}

export function sealReply(token: string, messageId: string, bot: Bot) {
  // Replayed provider messages must yield the same immutable event. Bind the nonce
  // to both the original message and the encrypted content under a separate key.
  const nonce = createHmac('sha256', key(bot, 'nonce')).update(JSON.stringify([messageId, token])).digest().subarray(0, 12);
  const cipher = createCipheriv('aes-256-gcm', key(bot, 'encryption'), nonce);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function openReply(value: unknown, bot: Bot): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const bytes = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key(bot, 'encryption'), bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8');
  } catch {
    // A replaced bot credential cannot use the previous session's context.
    return undefined;
  }
}
