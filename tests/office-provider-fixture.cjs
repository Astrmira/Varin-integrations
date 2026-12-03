const assert = require('node:assert/strict');
const { appendFile } = require('node:fs/promises');

const ns = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"';
const multi = content => new Response('<?xml version="1.0"?><d:multistatus ' + ns + '>' + content + '</d:multistatus>',
  { status: 207, headers: { 'Content-Type': 'application/xml' } });
const props = (href, body) => '<d:response><d:href>' + href + '</d:href><d:propstat><d:prop>' + body +
  '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';
const calendarPath = '/calendars/owner/work/';
const etag = '"caldav-event-v1"';
const pathFor = 'https://graph.microsoft.com/v1.0';
const report = (provider, event) => appendFile(process.env.INTEGRATIONS_TEST_OFFICE_LOG, JSON.stringify({ provider, ...event }) + '\n');
const isoBasic = date => date.toISOString().replace(/[-:]|\.\d{3}/g, '');
const csv = 'source,total\noutlook,42\n';
const graphMessage = () => ({ id: 'outlook-message', subject: 'Fixture Outlook original', parentFolderId: 'outlook-inbox-id',
  conversationId: 'outlook-thread', receivedDateTime: new Date().toISOString(), internetMessageId: '<outlook-original@example.test>',
  from: { emailAddress: { address: 'sender@example.test' } }, body: { contentType: 'text', content: 'Original Outlook text.' }, hasAttachments: true });
let googleSeen = false, microsoftMail = false, microsoftCalendar = false;

module.exports = async function officeProvider(url, init) {
  if (!process.env.INTEGRATIONS_TEST_OFFICE_LOG) return;
  const authorization = new Headers(init.headers).get('authorization');
  const path = url.pathname;
  if (url.hostname === 'caldav.fixture.invalid') {
    assert.equal(authorization, 'Basic ' + Buffer.from('calendar-owner:fixture-calendar-password').toString('base64'));
    if (init.method === 'PROPFIND') {
      if (path === '/.well-known/caldav') return new Response(null, { status: 301, headers: { Location: '/dav/' } });
      if (path === '/dav/') return multi(props('/dav/', '<d:current-user-principal><d:href>/principal/owner/</d:href></d:current-user-principal>'));
      if (path === '/principal/owner/') return multi(props(path, '<c:calendar-home-set><d:href>/calendars/owner/</d:href></c:calendar-home-set>'));
      if (path === '/calendars/owner/') return multi(props(calendarPath, '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>' +
        '<d:displayname>Work</d:displayname><d:sync-token>before</d:sync-token>'));
      return multi(props(calendarPath, '<d:sync-token>before</d:sync-token>'));
    }
    if (path === calendarPath && init.method === 'REPORT') {
      assert.match(init.body, /sync-collection/);
      return multi((init.body.includes('>before<') ? props(calendarPath + 'event.ics', '<d:getetag>' + etag + '</d:getetag>') : '') +
        '<d:sync-token>after</d:sync-token>');
    }
    if (path === calendarPath + 'event.ics' && init.method === 'GET') {
      return new Response(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Varin Test//EN', 'BEGIN:VEVENT', 'UID:caldav-fixture',
        'DTSTAMP:' + isoBasic(new Date(Date.now() + 1000)), 'DTSTART:20271203T130000Z', 'DTEND:20271203T140000Z',
        'SUMMARY:Fixture CalDAV calendar change', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'), { headers: { ETag: etag } });
    }
    throw new Error('Unexpected CalDAV fixture request.');
  }
  if (url.hostname === 'login.microsoftonline.com') {
    assert.equal(init.body.get('code'), 'ms-fixture-code');
    assert.equal(init.body.get('grant_type'), 'authorization_code');
    assert.ok(init.body.get('code_verifier'));
    return Response.json({ access_token: 'fixture-outlook-token', refresh_token: 'fixture-outlook-refresh', expires_in: 3600 });
  }
  if (url.hostname === 'graph.microsoft.com') {
    assert.equal(authorization, 'Bearer fixture-outlook-token');
    const preferences = new Headers(init.headers).get('prefer');
    if (path !== '/v1.0/me') assert.match(preferences, /IdType="ImmutableId"/);
    if (path === '/v1.0/me') return Response.json({ id: 'ms-fixture-account' });
    if (path === '/v1.0/me/mailFolders/inbox' || path === '/v1.0/me/calendar') return Response.json({ id: path.split('/').at(-1) });
    if (path.endsWith('/messages/delta')) {
      const items = microsoftMail ? [] : [graphMessage()]; microsoftMail = true;
      return Response.json({ value: items, '@odata.deltaLink': pathFor + '/me/mailFolders/inbox/messages/delta?%24deltatoken=new' });
    }
    if (path.endsWith('/calendarView/delta')) {
      const now = Date.now(), day = 86_400_000;
      if (!url.searchParams.has('$deltatoken')) {
        const start = Date.parse(url.searchParams.get('startDateTime')), end = Date.parse(url.searchParams.get('endDateTime'));
        assert.ok(start < now && end > now + 80 * day, 'Outlook should watch a moving window when dates are left blank.');
      }
      const value = microsoftCalendar ? [] : [{ id: 'outlook-event', '@odata.etag': 'W/"outlook-event-fixture"', subject: 'Fixture Outlook calendar change',
        lastModifiedDateTime: new Date(now + 1000).toISOString(), start: { dateTime: new Date(now + day).toISOString(), timeZone: 'UTC' },
        end: { dateTime: new Date(now + day + 3_600_000).toISOString(), timeZone: 'UTC' } }];
      microsoftCalendar = true;
      return Response.json({ value, '@odata.deltaLink': pathFor + '/me/calendarView/delta?%24deltatoken=new' });
    }
    if (path === '/v1.0/me/messages/outlook-message') return Response.json(graphMessage());
    if (path === '/v1.0/me/messages/outlook-message/attachments') return Response.json({ value: [{ id: 'file-in',
      '@odata.type': '#microsoft.graph.fileAttachment', name: 'fixture-microsoft-365.csv', contentType: 'text/csv', size: csv.length }] });
    if (path.endsWith('/file-in/$value')) return new Response(csv, { headers: { 'Content-Type': 'text/csv' } });
    if (path === '/v1.0/me/messages/outlook-message/createReply') {
      await report('outlook', { action: 'reply-draft', comment: JSON.parse(init.body).comment });
      return Response.json({ id: 'reply-draft' }, { status: 201 });
    }
    if (path === '/v1.0/me/messages/reply-draft/attachments') {
      const body = JSON.parse(init.body);
      await report('outlook', { action: 'attach', name: body.name, contents: Buffer.from(body.contentBytes, 'base64').toString() });
      return Response.json({ id: 'file-out' }, { status: 201 });
    }
    if (path === '/v1.0/me/messages/reply-draft/send') {
      await report('outlook', { action: 'submit' });
      return new Response(null, { status: 202 });
    }
    throw new Error('Unexpected Microsoft Graph fixture request.');
  }
  if (url.hostname === 'www.googleapis.com' && path.startsWith('/calendar/v3/')) {
    assert.equal(authorization, 'Bearer google-fixture-token');
    if (path.endsWith('/primary')) return Response.json({ id: 'owner@example.test', summary: 'Fixture calendar' });
    if (path.endsWith('/events')) {
      const items = googleSeen ? [] : [{ id: 'google-calendar-event', etag: 'v1', summary: 'Fixture Google calendar change',
        updated: new Date(Date.now() + 1000).toISOString(), start: { date: '2027-12-03' }, end: { date: '2027-12-04' } }];
      googleSeen = true;
      return Response.json({ items, nextSyncToken: 'sync-stable' });
    }
  }
};
