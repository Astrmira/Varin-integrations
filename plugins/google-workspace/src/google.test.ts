import assert from 'node:assert/strict';
import test from 'node:test';
import type { VarinEventBatch } from '@varin/extension-contract';
import { authenticateGoogle, beginGoogle, watchRedirect } from './oauth.js';
import { GmailClient, syncInbox } from './gmail.js';
import { mcpPreset } from './preset.js';

const signal = () => new AbortController().signal;
test('the watch can retry the same page without advancing the cursor until the last page commits', async () => {
  const batches: VarinEventBatch[] = [];
  let fail = true;
  const client = new GmailClient('token', async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/history')) {
      assert.equal(url.searchParams.get('startHistoryId'), '100');
      if (!url.searchParams.has('pageToken')) return Response.json({ historyId: '108', nextPageToken: 'next', history: [
        { id: '101', messagesAdded: [{ message: { id: 'mail-a' } }] },
      ] });
      if (fail) throw new Error('connection lost');
      return Response.json({ historyId: '108', history: [{ id: '102', messagesAdded: [{ message: { id: 'mail-b' } }] }] });
    }
    const id = url.pathname.split('/').at(-1);
    assert.equal(url.searchParams.get('format'), 'metadata');
    return Response.json({ id, threadId: 'the-thread', internalDate: '1700000000000', payload: {
      headers: [{ name: 'From', value: 'Customer <customer@example.test>' }, { name: 'Subject', value: 'Schedule review' }],
    } });
  });
  const receiver = { submit: async (batch: VarinEventBatch) => { batches.push(batch); return { cursor: batch.nextCursor, accepted: batch.events.length, duplicates: 0 }; } };
  await assert.rejects(syncInbox(client, receiver, '100', signal()), /connection lost/);
  assert.equal(batches[0]?.nextCursor, '100');
  fail = false;
  assert.equal(await syncInbox(client, receiver, '100', signal()), '108');
  assert.deepEqual(batches.map(batch => batch.events.map(event => event.eventId)), [['mail-a'], ['mail-a'], ['mail-b']]);
  assert.equal(batches[2]?.events[0]?.senderId, 'customer@example.test');
  assert.equal(batches[2]?.events[0]?.objectId, 'the-thread');
});

test('an expired Gmail history cursor publishes a real coverage gap', async () => {
  const client = new GmailClient('token', async input => String(input).includes('/history') ? new Response(null, { status: 404 })
    : Response.json({ historyId: '200' }));
  assert.equal(await syncInbox(client, { submit: async batch => {
    assert.equal(batch.expectedCursor, '100');
    assert.equal(batch.coverage?.kind, 'from');
    assert.ok(batch.coverage.fromMs && batch.coverage.fromMs > 0);
    assert.deepEqual(batch.events, []);
    return { cursor: batch.nextCursor, accepted: 0, duplicates: 0 };
  } }, '100', signal()), '200');
});

test('only the explicitly labeled mail imports original bytes, including a missing file beside a valid one', async () => {
  const requested: string[] = [];
  const gmail = new GmailClient('token', async input => {
    const url = new URL(String(input));
    requested.push(url.pathname + url.search);
    if (url.pathname.endsWith('/attachments/gone')) return new Response(null, { status: 404 });
    if (url.pathname.endsWith('/attachments/existing')) return Response.json({ size: 2, data: Buffer.from([0, 255]).toString('base64url') });
    const labeled = url.pathname.endsWith('/wanted');
    const headers = [{ name: 'Subject', value: 'Files from the provider' }];
    const parts = [
      { partId: '0', filename: 'gone.csv', mimeType: 'text/csv', body: { attachmentId: 'gone' } },
      { partId: '1', filename: 'original.zip', mimeType: 'application/zip', body: { attachmentId: 'existing' } },
    ];
    return Response.json({ threadId: 'thread-1', labelIds: labeled ? ['INBOX', 'Label_42'] : ['INBOX'], internalDate: '1700000000000',
      payload: { headers, ...(url.searchParams.get('format') === 'full' ? { parts } : {}) } });
  }, 'Label_42');
  const other = await gmail.message('other', signal());
  assert.equal(other.files, undefined);
  assert.equal(requested.length, 1);
  const wanted = await gmail.message('wanted', signal());
  assert.deepEqual(wanted.files, [{ fileId: 'part:1', filename: 'original.zip', mimeType: 'application/zip', bytesBase64: 'AP8=' }]);
  assert.match(JSON.stringify(wanted.content.parts), /gone\.csv/);
});

test('the callback must match the original sign-in, and offline tokens preserve the selected Google identity', async () => {
  const client = { clientId: 'fixture.apps.googleusercontent.com' };
  const start = beginGoogle(client, 'google', 'inbox');
  assert.equal(start.kind, 'pending');
  if (start.kind !== 'pending') return;
  const params = new URL(start.authorizationUrl).searchParams;
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('redirect_uri'), watchRedirect);
  const call = { kind: 'complete' as const, provider: 'google', connectionId: 'inbox', state: start.state };
  await assert.rejects(authenticateGoogle(client, { ...call, redirect: `${watchRedirect}?state=unrelated&code=abc` }, signal(),
    async () => assert.fail('An unmatched callback never reaches Google')), /paste/i);
  const redirect = `${watchRedirect}?state=${params.get('state')}&code=abc`;
  const received: URLSearchParams[] = [];
  const result = await authenticateGoogle(client, { ...call, redirect }, signal(), async (url, options) => {
    if (String(url).includes('/token')) {
      received.push(options?.body as URLSearchParams);
      return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
    }
    return Response.json({ sub: 'original-google-account' });
  });
  assert.ok(received[0]?.get('code_verifier'));
  assert.equal(result.kind, 'token');
  if (result.kind === 'token') assert.equal(result.token.accountId, 'original-google-account');
});

test('MCP output selects only requested endpoints and keeps writes and account names explicit', () => {
  const { mcpServers } = mcpPreset({ id: 'client' }, [{ product: 'calendar', write: true }, { product: 'people', write: false }], '  Work account ');
  assert.deepEqual(Object.keys(mcpServers), ['google-calendar-work-account', 'google-people-work-account']);
  assert.ok(mcpServers['google-calendar-work-account']?.oauth.scope.endsWith('/calendar.events'));
  assert.ok(mcpServers['google-people-work-account']?.oauth.scope.includes('/contacts.readonly'));
  assert.equal(mcpServers['google-people-work-account']?.url, 'https://people.googleapis.com/mcp/v1');
});
