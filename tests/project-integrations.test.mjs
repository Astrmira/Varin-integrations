import assert from 'node:assert/strict';
import test from 'node:test';
import { ConnectedHttp } from '../shared/connected-http.ts';
import { Drive } from '../plugins/google-workspace/src/drive.ts';
import { OneDrive } from '../plugins/microsoft-365/src/drive.ts';
import { GitHub } from '../plugins/github/src/client.ts';
import { Todoist } from '../plugins/todoist/src/client.ts';
import { noteLink } from '../plugins/obsidian/src/host.ts';

const signal = AbortSignal.timeout(5000);

test('Google Drive and OneDrive resolve the current parent chain before importing scoped source material', async () => {
  const bytes = Buffer.from([9, 145, 0, 62]), downloads = [];
  const folderMime = 'application/vnd.google-apps.folder';
  const googleRows = {
    google: { mimeType: folderMime },
    nested: { mimeType: folderMime, parents: ['google'] },
    doc: { name: 'Spec', mimeType: 'application/vnd.google-apps.document', parents: ['nested'], version: '35' },
    other: { mimeType: 'text/plain', parents: [] },
  };
  const drive = new Drive('google', 'google-access', new ConnectedHttp('Google Drive', 'https://www.googleapis.com/drive/v3/', 'google-access', {},
    async (url, init) => {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer google-access');
      if (url.pathname.endsWith('/export')) {
        assert.match(url.searchParams.get('mimeType'), /wordprocessingml\.document$/);
        downloads.push('google');
        return new Response(bytes);
      }
      const id = url.pathname.split('/').at(-1);
      return Response.json({ id, name: id, ...googleRows[id] });
    }));
  const doc = await drive.read('doc', signal);
  assert.equal(doc.info.version, '35');
  assert.equal(doc.file.filename, 'Spec.docx');
  assert.equal(doc.exported, true);
  assert.deepEqual(Buffer.from(doc.file.bytesBase64, 'base64'), bytes);
  await assert.rejects(drive.read('other', signal), /outside the connected folder/);

  const signed = 'https://tenant.sharepoint.com/original?preauth=secret';
  const graphRows = {
    project: { folder: {} }, child: { folder: {}, parentReference: { id: 'project' } },
    'raw.csv': { file: { mimeType: 'text/csv' }, parentReference: { id: 'child' }, eTag: '"v2"', '@microsoft.graph.downloadUrl': signed },
    other: { file: {}, '@microsoft.graph.downloadUrl': signed },
  };
  const one = new OneDrive(async () => ({ accessToken: 'graph-access' }), async (url, init) => {
    const auth = new Headers(init.headers).get('authorization');
    if (url.href === signed) {
      assert.equal(auth, null);
      downloads.push('onedrive');
      return new Response(bytes);
    }
    assert.equal(auth, 'Bearer graph-access');
    const id = url.pathname.endsWith('/root:/Projects/Fixture') ? 'project' : url.pathname.split('/').at(-1);
    return Response.json({ id, name: id, ...graphRows[id] });
  });
  const original = await one.read('Projects/Fixture', 'raw.csv', signal);
  assert.deepEqual(Buffer.from(original.file.bytesBase64, 'base64'), bytes);
  assert.equal(original.info.version, '"v2"');
  assert.doesNotMatch(JSON.stringify(original), /preauth|graph-access/);
  await assert.rejects(one.read('Projects/Fixture', 'other', signal), /outside the connected folder/);
  assert.deepEqual(downloads, ['google', 'onedrive']);
});

test('Todoist preserves the command UUID for recovery and only submits incremental changes in the connected project', async () => {
  const commands = [];
  const api = new ConnectedHttp('Todoist', 'https://api.todoist.com/api/v1/', 'token', {}, async (url, init) => {
    assert.equal(url.pathname, '/api/v1/sync');
    if (init.body.has('commands')) {
      const [command] = JSON.parse(init.body.get('commands'));
      commands.push(command);
      if (commands.length === 1) throw new Error('Receipt lost');
      return Response.json({ sync_status: { [command.uuid]: 'ok' }, temp_id_mapping: { [command.temp_id]: 'new-task' } });
    }
    assert.equal(init.body.get('sync_token'), 'before');
    return Response.json({ sync_token: 'after', items: [
      { id: 'other', project_id: 'outside', content: 'Other project' },
      { id: 'keep', project_id: 'selected', content: 'Finished', checked: true, completed_at: '2026-12-03T01:00:00Z' },
    ] });
  });
  const todoist = new Todoist({ projectId: 'selected', token: 'token' }, api);
  const operation = () => todoist.command('item_add', { content: 'Keep the link', project_id: 'selected' }, 'operation', true, signal);
  assert.equal((await operation()).status, 'unknown');
  assert.equal(commands.length, 1);
  assert.equal((await operation()).data.taskId, 'new-task');
  assert.deepEqual(commands[0], commands[1]);
  assert.notEqual(commands[0].uuid, commands[0].temp_id);
  const controller = new AbortController(), events = [];
  await assert.rejects(todoist.watch('before', 'connected', { async submit(update) {
    assert.equal(update.expectedCursor, 'before');
    events.push(...update.events);
    if (update.nextCursor === 'after') controller.abort();
    return { cursor: update.nextCursor };
  } }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(events.map(event => [event.objectId, event.attributes.change]), [['keep', 'completed']]);
});

test('GitHub follows canonical pagination and ignores only its own result comments', async () => {
  const through = Math.floor(Date.now() / 1000) * 1000;
  const start = String(through - 2000), pages = [];
  const item = { id: 144, number: 19, title: 'Review the change', state: 'open', html_url: 'https://github.com/team/repo/issues/19' };
  const endpoint = 'https://api.github.com/';
  let write;
  const github = new GitHub({ repo: 'team/repo', token: 'token', repositoryId: '12', userId: '73' },
    new ConnectedHttp('GitHub', endpoint, 'token', {}, async (url, init) => {
      const recent = new Date(through - 1000).toISOString(), earlier = new Date(through - 2000).toISOString();
      if (init.method === 'POST') {
        write = JSON.parse(init.body).body;
        return Response.json({ html_url: item.html_url + '#issuecomment-2' });
      }
      pages.push(url.pathname);
      if (url.pathname.endsWith('/comments')) return Response.json([
        { id: 3, updated_at: earlier, body: 'A human follow-up', user: { id: 88 } },
        { id: 4, updated_at: recent, body: write, user: { id: 73 } },
      ]);
      const first = url.pathname === '/repos/team/repo/issues';
      const updatedAt = first ? recent : earlier;
      return Response.json([{ ...item, updated_at: updatedAt, comments: first ? 3 : 2 }],
        first ? { headers: { link: '<' + endpoint + 'repositories/12/issues?page=2>; rel="next"' } } : undefined);
    }));
  await github.comment(19, 'The result.', signal);
  const controller = new AbortController(), events = [];
  await assert.rejects(github.watch(start, 'connected', { async submit(update) {
    assert.equal(update.expectedCursor, start);
    events.push(...update.events);
    if (update.nextCursor !== start) controller.abort();
    return { cursor: update.nextCursor };
  } }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(pages, ['/repos/team/repo/issues', '/repos/team/repo/issues/19/comments', '/repositories/12/issues', '/repos/team/repo/issues/19/comments']);
  assert.equal(events.length, 1);
  assert.equal(events[0].occurredAtMs, through - 2000);
});

test('Obsidian links preserve nested note names and use a vault-relative Markdown path', () => {
  assert.equal(noteLink({ vault: 'Varin 项目', path: 'Notes\\Plan #1.md' }).url,
    'obsidian://open?vault=Varin%20%E9%A1%B9%E7%9B%AE&file=Notes%2FPlan%20%231.md');
  assert.throws(() => noteLink({ vault: 'Varin', path: '../Other.md' }), /relative/);
});
