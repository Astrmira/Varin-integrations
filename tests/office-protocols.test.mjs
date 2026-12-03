import assert from 'node:assert/strict';
import test from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { setTimeout as wait } from 'node:timers/promises';
import { simpleParser } from 'mailparser';
import { ImapMailbox } from '../plugins/mail/src/imap.ts';
import { makeMail, transmit, verifySmtp } from '../plugins/mail/src/smtp.ts';
import { mailServers, original } from './mail-servers.mjs';
import { Calendar } from '../plugins/caldav/src/calendar.ts';
import { Outlook } from '../plugins/microsoft-365/src/outlook.ts';
import { watchCalendar } from '../plugins/google-workspace/src/calendar.ts';

async function eventually(predicate) {
  const timeout = AbortSignal.timeout(5000);
  while (!predicate()) await wait(25, undefined, { signal: timeout });
}

test('IMAP stays read-only until a flag edit; SMTP over STARTTLS preserves reply headers and distinguishes a lost receipt', async t => {
  const servers = await mailServers({ smtpSecure: false });
  const previous = getCACertificates('default');
  setDefaultCACertificates([...previous, servers.certificate]);
  t.after(async () => { setDefaultCACertificates(previous); await servers.close(); });
  const signal = AbortSignal.timeout(15000);
  const mailbox = new ImapMailbox(servers.config);
  await Promise.all([mailbox.verify(signal), verifySmtp(servers.config.smtp, signal)]);
  assert.deepEqual(await mailbox.folders(signal).then(list => list.map(row => row.folder)), ['INBOX', 'Sent', 'Drafts']);
  const { messages } = await mailbox.search('INBOX', { all: true }, 10, undefined, signal);
  const ref = messages[0].ref;
  assert.equal(ref.uidValidity, '123');
  const message = await mailbox.read(ref, signal);
  assert.match(message.preview.text, /original bytes/);
  assert.ok(message.preview.text.includes('https://example.test/invoice'));
  assert.equal(message.mail.attachments[0].content.toString(), original);
  assert.ok(servers.observed.selected.every(value => value === 'EXAMINE'));
  assert.deepEqual(await mailbox.setFlags(ref, true, undefined, signal), ['\\Seen']);

  const target = { replyTo: ref };
  const content = [{ kind: 'text', text: 'The result.' }];
  const prepared = await makeMail(servers.config, target, content, 'same-operation', signal);
  const sent = await transmit(servers.config, prepared, signal);
  assert.equal(sent.status, 'applied');
  assert.equal(sent.data.delivery, 'server_accepted');
  assert.deepEqual(servers.observed.smtp[0].recipient, ['replies@example.test']);
  assert.equal(servers.observed.smtp[0].mail.inReplyTo, '<old@example.test>');
  assert.deepEqual(servers.observed.smtp[0].mail.references, '<old@example.test>');
  assert.equal((await simpleParser(prepared.bytes)).messageId, sent.data.messageId);
  await mailbox.saveDraft(prepared.bytes, undefined, signal);
  assert.equal(servers.observed.drafts.length, 1);
  assert.equal(servers.observed.smtp.length, 1);
  servers.loseSmtpReceipt();
  const uncertain = await transmit(servers.config, prepared, signal);
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.data.messageId, sent.data.messageId);
  assert.equal(servers.observed.smtp.length, 2);
});

test('IMAP resumes from the committed UID, skips reversed ranges and rejects stale references after a rebuild', async t => {
  const servers = await mailServers();
  const previous = getCACertificates('default');
  setDefaultCACertificates([...previous, servers.certificate]);
  t.after(async () => { setDefaultCACertificates(previous); await servers.close(); });
  const mailbox = new ImapMailbox(servers.config), seen = [], coverage = [];
  let cursor = null;
  const owner = { async submit(input) {
    assert.equal(input.expectedCursor, cursor);
    seen.push(...input.events);
    if (input.coverage) coverage.push(input.coverage);
    cursor = input.nextCursor;
    return { cursor, accepted: input.events.length, duplicates: 0 };
  } };
  const first = new AbortController();
  t.after(() => first.abort());
  const watch = mailbox.watch('fixture-mail', cursor, owner, first.signal);
  await eventually(() => servers.idle);
  assert.equal(seen.length, 0);
  servers.push('incoming');
  await eventually(() => seen.length === 1);
  const stale = seen[0].content.data.ref;
  assert.equal(seen[0].files[0].filename, 'fixture-mail.csv');
  servers.reconnect();
  await assert.rejects(watch, /closed/i);
  servers.push('while-disconnected', false);
  const unsupported = Promise.withResolvers();
  const resumed = new AbortController();
  t.after(() => resumed.abort());
  const next = mailbox.watch('fixture-mail', cursor, owner, resumed.signal).catch(unsupported.reject);
  await Promise.race([eventually(() => seen.length === 2 && servers.idle), unsupported.promise]);
  assert.equal(seen[1].content.data.ref.uid, 3);
  assert.equal(coverage.length, 1);
  resumed.abort();
  await next;
  servers.rebuild();
  await assert.rejects(mailbox.read(stale, AbortSignal.timeout(3000)), /rebuilt/);
  const stop = new AbortController();
  t.after(() => stop.abort());
  const rebuilt = mailbox.watch('fixture-mail', cursor, owner, stop.signal);
  await eventually(() => servers.idle);
  assert.equal(coverage.length, 2);
  assert.equal(JSON.parse(cursor).version, '124');
  stop.abort();
  await rebuilt;
});

test('CalDAV edits preserve recurrence and reject a stale version at the write', async () => {
  const base = 'https://example.test', calendar = base + '/calendars/team/', event = calendar + 'event.ics';
  const signal = AbortSignal.timeout(5000);
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:calendar-test', 'DTSTART;VALUE=DATE:20270601',
    'DTEND;VALUE=DATE:20270602', 'RRULE:FREQ=WEEKLY;COUNT=4', 'X-TEAM-ATTRIBUTE:preserve', 'SUMMARY:Before', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  let writes = 0;
  const client = new Calendar({ base, user: 'owner', password: 'fixture' }, async (url, init) => {
    assert.match(new Headers(init.headers).get('authorization'), /^Basic /);
    assert.ok(String(url).startsWith(calendar));
    if (init.method === 'GET') return new Response(ics, { headers: { ETag: '"original"' } });
    assert.equal(init.method, 'PUT');
    if (String(url) === event) {
      assert.equal(new Headers(init.headers).get('If-Match'), '"original"');
      assert.match(init.body, /SUMMARY:After/);
      assert.match(init.body, /RRULE:FREQ=WEEKLY/);
      assert.match(init.body, /X-TEAM-ATTRIBUTE:preserve/i);
      writes++;
      return new Response(null, { status: writes > 1 ? 412 : 204, headers: { ETag: '"new"' } });
    }
    assert.equal(new Headers(init.headers).get('If-None-Match'), '*');
    assert.match(init.body, /DTSTART;VALUE=DATE:20270601/);
    assert.match(init.body, /DTEND;VALUE=DATE:20270602/);
    return new Response(null, { status: 201, headers: { ETag: '"created"' } });
  });
  const originalVersion = { calendar, event, etag: '"original"' };
  assert.equal((await client.edit(originalVersion, { title: 'After' }, signal)).etag, '"new"');
  await assert.rejects(() => client.edit(originalVersion, { title: 'After' }, signal), /changed on the server/);
  assert.equal((await client.create(calendar, { title: 'All day', start: '2027-06-01', end: '2027-06-02' }, 'fixture-operation', signal)).etag, '"created"');
});

test('Outlook keeps the draft ID when a send receipt is lost, and uploads large originals without forwarding its access token', async () => {
  const token = { kind: 'oauth', provider: 'microsoft', accountId: 'fixture', accessToken: 'fixture-graph-token' };
  const payload = Buffer.alloc(4 * 1024 * 1024, 63);
  const received = [];
  let appendCount = 0;
  const client = new Outlook(async () => token, async (input, init) => {
    const url = new URL(input);
    if (url.hostname === 'outlook.office.com') {
      assert.equal(new Headers(init.headers).get('authorization'), null);
      received.push(Buffer.from(init.body));
      return new Response(null, { status: received.reduce((sum, part) => sum + part.length, 0) === payload.length ? 201 : 200 });
    }
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-graph-token');
    assert.match(new Headers(init.headers).get('prefer'), /ImmutableId/);
    if (url.pathname.endsWith('/messages')) return Response.json({ id: 'stable-draft' }, { status: 201 });
    if (url.pathname.endsWith('/createUploadSession')) {
      appendCount++;
      return Response.json({ uploadUrl: 'https://outlook.office.com/upload?task=signed' }, { status: 201 });
    }
    if (url.pathname.endsWith('/stable-draft/send')) throw new Error('Response lost after sending');
    throw new Error('Unexpected request.');
  });
  const result = await client.deliver({ to: ['requester@example.test'], subject: 'Draft result' },
    [{ kind: 'attachment', attachment: { ref: 'file:source', filename: 'original.bin', mimeType: 'application/octet-stream' } }],
    AbortSignal.timeout(5000), { readAttachment: async () => ({ bytesBase64: payload.toString('base64'), eof: true }) });
  assert.equal(appendCount, 1);
  assert.deepEqual(Buffer.concat(received), payload);
  assert.equal(result.status, 'unknown');
  assert.equal(result.data.messageId, 'stable-draft');
});

test('Google Calendar commits all pages before replacing its sync token and records an expired-token gap', async () => {
  const controller = new AbortController(), calls = [], changes = [], coverage = [];
  let cursor = JSON.stringify({ sync: 'old' });
  const owner = { async submit(input) {
    assert.equal(input.expectedCursor, cursor);
    changes.push(...input.events);
    if (input.coverage) coverage.push(input.coverage);
    cursor = input.nextCursor;
    if (cursor === JSON.stringify({ sync: 'replacement' })) controller.abort();
    return { cursor };
  } };
  const run = watchCalendar('primary', 'calendar-account', cursor, async () => 'calendar-token', owner, controller.signal, async (input, init) => {
    const url = new URL(input), sync = url.searchParams.get('syncToken'), page = url.searchParams.get('pageToken');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer calendar-token');
    calls.push([sync, page]);
    if (sync) return new Response(null, { status: 410 });
    if (!page) return Response.json({ nextPageToken: 'page-2', items: [] });
    return Response.json({ nextSyncToken: 'replacement', items: [{ id: 'new', etag: 'version', summary: 'An event',
      updated: new Date(Date.now() + 1000).toISOString() }] });
  });
  await assert.rejects(run, { name: 'AbortError' });
  assert.deepEqual(calls, [['old', null], [null, null], [null, 'page-2']]);
  assert.equal(changes[0].objectId, 'new');
  assert.equal(JSON.parse(cursor).sync, 'replacement');
  assert.ok(coverage.every(row => row.kind === 'from'));
});
