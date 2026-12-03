const assert = require('node:assert/strict');
const { appendFile } = require('node:fs/promises');

const pageId = '12345678-abcd-1234-abcd-1234567890ab';
const repository = '/repos/fixture-team/fixture-project';
const issueUrl = 'https://github.com' + repository.replace('/repos', '') + '/issues/42';
const caption = 'Fixture project requests a task';
const readme = 'Use the existing parser for the import.';
const finalAnswer = 'I tracked the parser work in Todoist.';
let issueAt;

async function log(action, data) {
  await appendFile(process.env.INTEGRATIONS_TEST_WORK_LOG, JSON.stringify({ action, ...data }) + '\n');
}

async function provider(url, init) {
  if (!process.env.INTEGRATIONS_TEST_WORK_LOG) return;
  const auth = new Headers(init.headers).get('authorization'), resource = url.pathname;
  if (url.hostname === 'api.github.com') {
    if ((resource === '/user' || resource.startsWith('/user/')) && auth !== 'Bearer fixture-github-key') return;
    assert.equal(auth, 'Bearer fixture-github-key');
    if (resource === repository) return Response.json({ id: 176, full_name: 'fixture-team/fixture-project', default_branch: 'main',
      html_url: 'https://github.com/fixture-team/fixture-project' });
    if (resource === '/user') return Response.json({ id: 103 });
    if (resource === repository + '/issues/comments') {
      issueAt ??= new Date(Math.ceil((Date.now() + 1000) / 1000) * 1000);
      return Response.json(issueAt.getTime() > Date.now() ? [] : [{ id: 41, issue_url: 'https://api.github.com' + repository + '/issues/42',
        html_url: issueUrl + '#issuecomment-41', updated_at: issueAt.toISOString(), user: { id: 77, login: 'teammate' },
        body: caption + '\n\nLink the source, create a task and comment on this issue.' }]);
    }
    if (resource === repository + '/issues' || resource === repository + '/issues/42') {
      const issue = { id: 42, number: 42, state: 'open', title: 'Parser work',
        html_url: issueUrl, updated_at: issueAt.toISOString(), user: { login: 'fixture-owner' } };
      return Response.json(resource.endsWith('/42') ? issue : issueAt.getTime() > Date.now() ? [] : [issue]);
    }
    if (resource === repository + '/issues/42/comments' && init.method === 'POST') {
      await log('github-comment', JSON.parse(init.body));
      return Response.json({ id: 1, html_url: issueUrl + '#issuecomment-1', body: JSON.parse(init.body).body,
        updated_at: new Date().toISOString(), user: { id: 103, login: 'fixture-owner' } }, { status: 201 });
    }
    throw new Error('Unexpected GitHub fixture request: ' + resource);
  }
  if (url.hostname === 'api.notion.com') {
    assert.equal(auth, 'Bearer fixture-notion-key');
    if (resource === '/v1/users/me') return Response.json({ id: 'fixture-notion-owner' });
    if (resource === '/v1/pages/' + pageId) return Response.json({ id: pageId, url: 'https://www.notion.so/' + pageId });
    if (resource === '/v1/pages/' + pageId + '/markdown') {
      if (init.method === 'PATCH') {
        await log('notion-append', JSON.parse(init.body));
        return Response.json({ object: 'page_markdown', id: pageId });
      }
      await log('notion-read', {});
      return Response.json({ object: 'page_markdown', id: pageId, markdown: '# Project notes\n\n' + readme });
    }
    throw new Error('Unexpected Notion fixture request: ' + resource);
  }
  if (url.hostname === 'api.todoist.com') {
    assert.equal(auth, 'Bearer fixture-todoist-key');
    if (resource === '/api/v1/projects/project-fixture') return Response.json({ id: 'project-fixture', name: 'Fixture task project' });
    if (resource === '/api/v1/sync') {
      const { commands, resource_types } = Object.fromEntries(init.body);
      if (resource_types === '["user"]') return Response.json({ user: { id: 'fixture-todoist-owner' } });
      if (commands) {
        const [command] = JSON.parse(commands);
        await log('todoist-command', command);
        return Response.json({ sync_status: { [command.uuid]: 'ok' }, temp_id_mapping: { [command.temp_id]: 'parser-task' } });
      }
    }
    throw new Error('Unexpected Todoist fixture request: ' + resource);
  }
  if (url.hostname === 'www.googleapis.com' && resource === '/drive/v3/files/google-project') {
    assert.equal(auth, 'Bearer google-fixture-token');
    return Response.json({ id: 'google-project', name: 'Fixture Google folder', mimeType: 'application/vnd.google-apps.folder' });
  }
  if (url.hostname === 'login.microsoftonline.com' && resource.endsWith('/token')) {
    assert.equal(init.body.get('code'), 'ms-work-code');
    return Response.json({ access_token: 'fixture-onedrive-token', refresh_token: 'fixture-onedrive-refresh', expires_in: 3600 });
  }
  if (url.hostname === 'graph.microsoft.com') {
    assert.equal(auth, 'Bearer fixture-onedrive-token');
    if (resource === '/v1.0/me') return Response.json({ id: 'fixture-onedrive-account' });
    if (resource === '/v1.0/me/drive/root:/Projects/Fixture')
      return Response.json({ id: 'ms-project', name: 'Fixture OneDrive folder', folder: {} });
    throw new Error('Unexpected OneDrive fixture request: ' + resource);
  }
  if (url.hostname === 'open.feishu.cn') {
    if (resource.endsWith('/drive/v1/files')) {
      assert.equal(auth, 'Bearer feishu-fixture-token');
      assert.equal(url.searchParams.get('folder_token'), 'folder-fixture');
      return Response.json({ code: 0, data: { files: [{ token: 'doc-fixture', type: 'docx', name: 'Original architecture',
        url: 'https://fixture.feishu.cn/docx/doc-fixture' }], has_more: false } });
    }
    if (resource.endsWith('/docx/v1/documents/doc-fixture/raw_content')) {
      assert.equal(auth, 'Bearer feishu-fixture-token');
      return Response.json({ code: 0, data: { content: 'The import is asynchronous.' } });
    }
  }
}

module.exports = { provider, pageId, issueUrl, caption, readme, finalAnswer };
