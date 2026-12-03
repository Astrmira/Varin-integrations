import { createHash } from 'node:crypto';
import { createTransport, type SendMailOptions } from 'nodemailer';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import type { VarinToolEffectReport, VarinDeferredEffectPart } from '@varin/extension-sdk';
import { messageParts, type NativeReads } from '../../../shared/message-delivery.js';
import { record, string } from '../../../shared/host.js';
import { address, type Endpoint, type MailConfig } from './config.js';
import { ImapMailbox, messageRef } from './imap.js';

type Composed = { from: string; to: string[]; messageId: string; bytes: Buffer };
type SmtpError = Error & { code?: string; responseCode?: number; command?: string };

async function session<T>(endpoint: Endpoint, signal: AbortSignal, command: (connection: SMTPConnection) => Promise<T>) {
  signal.throwIfAborted();
  const connection = new SMTPConnection({ host: endpoint.host, port: endpoint.port, secure: endpoint.secure,
    requireTLS: !endpoint.secure, logger: false, debug: false });
  const failed = Promise.withResolvers<never>();
  const stop = () => { failed.reject(signal.reason); connection.close(); };
  connection.on('error', failed.reject);
  connection.on('end', () => failed.reject(new Error('SMTP connection ended before its response.')));
  signal.addEventListener('abort', stop, { once: true });
  try {
    return await Promise.race([failed.promise, (async () => {
      await new Promise<void>((resolve, reject) => connection.connect(error => error ? reject(error) : resolve()));
      await new Promise<void>((resolve, reject) => connection.login({ user: endpoint.user, pass: endpoint.password },
        error => error ? reject(error) : resolve()));
      signal.throwIfAborted();
      return command(connection);
    })()]);
  } finally {
    signal.removeEventListener('abort', stop);
    connection.close();
  }
}

export async function verifySmtp(endpoint: Endpoint, signal: AbortSignal) {
  try { await session(endpoint, signal, async () => {}); }
  catch { throw new Error('SMTP could not authenticate. Check its server, TLS mode and credentials.'); }
}

export async function makeMail(config: MailConfig, raw: unknown, parts: VarinDeferredEffectPart[], operation: string, signal: AbortSignal,
  reads?: NativeReads): Promise<Composed> {
  const target = record(raw);
  let to: string[], subject: string, inReplyTo: string | undefined, references: string[] | undefined;
  if (target.replyTo) {
    const original = await new ImapMailbox(config).read(messageRef(target.replyTo), signal);
    to = original.recipients.map(entry => address(entry.address));
    subject = original.preview.subject;
    if (!/^re:/i.test(subject)) subject = 'Re: ' + subject;
    inReplyTo = original.messageId;
    references = original.references;
  } else {
    if (!Array.isArray(target.to)) throw new Error('Select recipients or use the original reply target.');
    to = target.to.map(address);
    subject = string(target.subject, 'Subject').trim();
  }
  to = [...new Set(to)];
  if (!to.length) throw new Error('The message has no recipient.');
  const messageId = '<' + createHash('sha256').update(operation).digest('hex') + '@' + config.from.split('@').at(-1) + '>';
  const rows: string[] = [], attachments: NonNullable<SendMailOptions['attachments']> = [];
  for await (const part of messageParts(parts, Infinity, signal, reads)) {
    if ('text' in part) rows.push(part.text);
    else attachments.push({ content: part.bytes, filename: part.filename, contentType: part.mimeType });
  }
  if (!rows.length && !attachments.length) throw new Error('There is no text or file to send.');
  const composer = createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const result = await composer.sendMail({ from: config.from, to, subject, text: rows.join('\n\n'), messageId, inReplyTo, references,
    attachments, disableFileAccess: true, disableUrlAccess: true });
  return { from: config.from, to, messageId, bytes: result.message as Buffer };
}

export async function transmit(config: MailConfig, mail: Composed, signal: AbortSignal): Promise<VarinToolEffectReport> {
  if (!config.smtp) return { status: 'rejected', data: { delivery: 'smtp_not_configured' } };
  let submitted = false;
  try {
    const receipt = await session(config.smtp, signal, connection => new Promise<SMTPConnection.SentMessageInfo>((resolve, reject) => {
      submitted = true;
      connection.send({ from: mail.from, to: mail.to, size: mail.bytes.length }, mail.bytes,
        (error, value) => error ? reject(error) : resolve(value));
    }));
    const accepted = receipt.accepted, rejected = receipt.rejected;
    return { status: accepted.length ? rejected.length ? 'partial' : 'applied' : 'rejected',
      data: { delivery: accepted.length ? 'server_accepted' : 'rejected', messageId: mail.messageId, accepted, rejected } };
  } catch (error) {
    const failure = error as SmtpError;
    const responseCode = typeof failure.responseCode === 'number' ? failure.responseCode : undefined;
    const rejected = !submitted || Boolean(responseCode && responseCode >= 400) ||
      ['MAIL FROM', 'RCPT TO', 'API'].includes(failure.command ?? '');
    return { status: rejected ? 'rejected' : 'unknown', data: { delivery: rejected ? 'rejected' : 'outcome_unknown', messageId: mail.messageId,
      ...(responseCode && { smtpCode: responseCode }),
      message: rejected ? 'Check the SMTP settings, recipients and server response.' : 'Check Sent for this Message-ID before sending again.' } };
  }
}
