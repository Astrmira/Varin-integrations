import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:tls';
import { SMTPServer } from 'smtp-server';
import selfsigned from 'selfsigned';
import { simpleParser } from 'mailparser';

export const account = 'bot@example.test';
const password = 'fixture-app-password';
export const sender = 'sender@example.test';
export const original = 'source,total\nimap,41\n';
export const subject = 'Fixture IMAP original';
const folders = ['INBOX', 'Sent', 'Drafts'];
const imapDate = date => date.toUTCString().replace(/^\w{3}, /, '').replace(/(\d{2}) (\w{3}) (\d{4}) (.*) GMT/, '$1-$2-$3 $4 +0000');

export async function mailServers({ smtpSecure = true } = {}) {
  const certificate = await selfsigned.generate([{ name: 'commonName', value: 'localhost' }], {
    extensions: [{ name: 'basicConstraints', cA: true }, { name: 'subjectAltName', altNames: [
      { type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' },
    ] }],
  });
  const secured = { key: certificate.private, cert: certificate.cert };
  let validity = 123, dropReply = false;
  const sockets = new Set(), boxes = new Map(folders.map(folder => [folder, []]));
  const observed = { selected: [], searches: [], smtp: [], drafts: [] };
  const clients = new Map();
  let watched;
  const inbox = boxes.get('INBOX');
  const message = (tag, date) => Buffer.from([
    'From: Example Sender <' + sender + '>', 'Reply-To: replies@example.test', 'To: ' + account, 'Subject: ' + subject,
    'Date: ' + date.toUTCString(), 'Message-ID: <' + tag + '@example.test>', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="fixture-boundary"', '', '--fixture-boundary',
    'Content-Type: text/html; charset=UTF-8', '', '<p>Fixture mail with <strong>original bytes</strong>. <a href="https://example.test/invoice">Invoice</a></p>', '--fixture-boundary',
    "Content-Type: text/csv; name*=utf-8''fixture-mail.csv", "Content-Disposition: attachment; filename*=utf-8''fixture-mail.csv",
    'Content-Transfer-Encoding: base64', '', Buffer.from(original).toString('base64'), '--fixture-boundary--', '',
  ].join('\r\n'));
  function push(tag, notify = true, date = new Date()) {
    inbox.push({ uid: (inbox.at(-1)?.uid ?? 0) + 1, date, raw: message(tag, date), flags: new Set() });
    if (notify) for (const [socket, state] of clients) if (state.folder === 'INBOX') socket.write('* ' + inbox.length + ' EXISTS\r\n');
  }
  push('old', false, new Date(Date.now() - 60_000));

  const imap = createServer(secured, socket => {
    sockets.add(socket);
    const state = { folder: '', idle: null, literal: null, auth: null };
    clients.set(socket, state);
    socket.on('close', () => { sockets.delete(socket); clients.delete(socket); });
    socket.on('error', () => {});
    const line = value => socket.write(value + '\r\n');
    const capability = 'IMAP4rev1 IDLE UIDPLUS SPECIAL-USE AUTH=PLAIN SASL-IR';
    line('* OK [CAPABILITY ' + capability + '] fixture IMAP');
    let input = Buffer.alloc(0);
    socket.on('data', chunk => {
      input = Buffer.concat([input, chunk]);
      for (;;) {
        if (state.literal) {
          const { tag, length, folder } = state.literal;
          if (input.length < length + 2) return;
          const raw = input.subarray(0, length);
          input = input.subarray(length + 2);
          state.literal = null;
          const entries = boxes.get(folder);
          const uid = (entries.at(-1)?.uid ?? 0) + 1;
          entries.push({ uid, date: new Date(), raw, flags: new Set(['\\Draft', '\\Seen']) });
          observed.drafts.push(raw);
          line(tag + ' OK [APPENDUID ' + validity + ' ' + uid + '] appended');
          continue;
        }
        const end = input.indexOf('\r\n');
        if (end < 0) return;
        const command = input.subarray(0, end).toString();
        input = input.subarray(end + 2);
        if (state.auth) {
          const expected = Buffer.from(command, 'base64').toString().split('\0').slice(-2);
          line(state.auth + (expected[0] === account && expected[1] === password ? ' OK authenticated' : ' NO credentials rejected'));
          state.auth = null;
          continue;
        }
        if (command === 'DONE') {
          line(state.idle + ' OK idle done');
          state.idle = null;
          continue;
        }
        const [, tag, op, args = ''] = /^(\S+)\s+(\S+)(?:\s+(.*))?$/.exec(command) ?? [];
        const verb = op?.toUpperCase(), ok = (body = 'completed') => line(tag + ' OK ' + body);
        const path = args.match(/^(?:"([^"]+)"|(\S+))/);
        const mailbox = path?.[1] ?? path?.[2];
        const selected = boxes.get(state.folder) ?? [];
        if (verb === 'CAPABILITY') { line('* CAPABILITY ' + capability); ok(); }
        else if (verb === 'AUTHENTICATE') {
          const payload = args.split(/\s+/)[1];
          if (payload) {
            const [user, secret] = Buffer.from(payload, 'base64').toString().split('\0').slice(-2);
            user === account && secret === password ? ok() : line(tag + ' NO credentials rejected');
          } else { state.auth = tag; line('+'); }
        } else if (verb === 'LOGIN') {
          args.replaceAll('"', '') === account + ' ' + password ? ok() : line(tag + ' NO credentials rejected');
        } else if (verb === 'LIST' || verb === 'LSUB') {
          if (args === '"" ""') line('* LIST (\\Noselect) "/" ""');
          else for (const folder of folders) line('* LIST (\\HasNoChildren' + (folder === 'INBOX' ? '' : ' \\' + folder) + ') "/" "' + folder + '"');
          ok();
        } else if (verb === 'EXAMINE' || verb === 'SELECT') {
          const box = boxes.get(mailbox);
          if (!box) { line(tag + ' NO no such folder'); continue; }
          state.folder = mailbox;
          observed.selected.push(verb);
          line('* FLAGS (\\Seen \\Flagged \\Draft)');
          line('* ' + box.length + ' EXISTS');
          line('* 0 RECENT');
          line('* OK [UIDVALIDITY ' + validity + '] valid');
          line('* OK [UIDNEXT ' + ((box.at(-1)?.uid ?? 0) + 1) + '] next uid');
          ok(verb === 'EXAMINE' ? '[READ-ONLY] opened' : '[READ-WRITE] opened');
        } else if (verb === 'IDLE') { state.idle = tag; watched = socket; line('+ idling'); }
        else if (verb === 'UID' && /^SEARCH\b/i.test(args)) {
          const above = Number(/\bUID\s+(\d+):\*/i.exec(args)?.[1] ?? 1);
          observed.searches.push(above);
          let matching = selected.filter(entry => entry.uid >= above);
          if (above > (selected.at(-1)?.uid ?? 0)) matching = selected.length ? [selected.at(-1)] : [];
          line('* SEARCH' + matching.map(entry => ' ' + entry.uid).join('')); ok();
        } else if (verb === 'UID' && /^FETCH\b/i.test(args)) {
          const ids = args.split(/\s+/)[1]?.split(',').map(Number) ?? [];
          for (const item of selected.filter(entry => ids.includes(entry.uid))) {
            let header = '* ' + (selected.indexOf(item) + 1) + ' FETCH (UID ' + item.uid + ' FLAGS (' + [...item.flags].join(' ') + ') INTERNALDATE "' + imapDate(item.date) + '"';
            if (/\bENVELOPE\b/i.test(args)) header += ' ENVELOPE ("' + item.date.toUTCString() + '" "' + subject +
              '" (("Sender" NIL "sender" "example.test")) NIL NIL NIL NIL NIL NIL "<envelope@example.test>")';
            if (/BODY/i.test(args)) {
              line(header + ' BODY[] {' + item.raw.length + '}');
              socket.write(item.raw);
              line(')');
            } else line(header + ')');
          }
          ok();
        } else if (verb === 'UID' && /^STORE\b/i.test(args)) {
          const [, rawUid, operation, flags] = /STORE\s+(\d+)\s+([+-])FLAGS(?:\.SILENT)?\s+\(([^)]*)\)/i.exec(args) ?? [];
          const entry = selected.find(item => item.uid === Number(rawUid));
          if (entry) for (const flag of flags.split(/\s+/)) operation === '+' ? entry.flags.add(flag) : entry.flags.delete(flag);
          ok();
        } else if (verb === 'APPEND') {
          state.literal = { tag, folder: mailbox, length: Number(/\{(\d+)\}$/.exec(args)?.[1]) };
          line('+ ready');
        } else if (verb === 'NOOP') ok();
        else if (verb === 'LOGOUT') { line('* BYE'); ok(); socket.end(); }
        else line(tag + ' BAD unsupported fixture command ' + verb + ' ' + args.split(' ')[0]);
      }
    });
  });
  imap.listen(0, '127.0.0.1');
  await once(imap, 'listening');
  const smtp = new SMTPServer({ ...secured, secure: smtpSecure, authMethods: ['PLAIN', 'LOGIN'],
    onAuth(auth, _session, callback) {
      if (auth.username !== account || auth.password !== password) callback(new Error('Invalid fixture credentials'));
      else callback(null, { user: account });
    },
    onData(stream, session, callback) {
      void simpleParser(stream).then(mail => {
        observed.smtp.push({ mail, recipient: session.envelope.rcptTo.map(row => row.address) });
        if (dropReply) {
          // Close after accepting the message bytes, before sending a 250 response.
          for (const item of smtp.connections) item._socket.destroy();
        } else callback(null, 'queued by fixture');
      }, callback);
    },
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp.server, 'listening');
  return {
    observed, certificate: certificate.cert, push, get idle() { return Boolean(watched && clients.get(watched)?.idle); },
    reconnect() { watched?.destroy(); },
    rebuild() { validity++; inbox.splice(0, inbox.length); watched?.destroy(); },
    loseSmtpReceipt() { dropReply = true; },
    config: { from: account, folder: 'INBOX',
      imap: { host: '127.0.0.1', port: imap.address().port, secure: true, user: account, password },
      smtp: { host: '127.0.0.1', port: smtp.server.address().port, secure: smtpSecure, user: account, password } },
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all([new Promise(resolve => smtp.close(resolve)), new Promise(resolve => imap.close(resolve))]);
    },
  };
}
