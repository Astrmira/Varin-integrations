const assert = require('node:assert/strict');
const { appendFile } = require('node:fs/promises');

const login = 'https://login-mcp.fixture.invalid';
const notion = 'https://mcp.notion.com/mcp';
const google = 'https://tasksmcp.googleapis.com/mcp/v1';
const token = 'catalog-fixture-access';
const record = (action, value) => appendFile(process.env.INTEGRATIONS_TEST_MCP, JSON.stringify({ action, value }) + '\n');

module.exports = async function mcpProvider(url, init) {
  if (!process.env.INTEGRATIONS_TEST_MCP) return;
  if (url.href === 'https://raw.githubusercontent.com/Astrmira/Varin-plugins/main/catalog/v1.json') {
    return Response.json({ schemaVersion: 1, entries: [], mcp: require('../mcp/catalog.json') });
  }
  if (url.origin === login) {
    if (url.pathname === '/.well-known/oauth-authorization-server') return Response.json({
      issuer: login, authorization_endpoint: login + '/authorize', token_endpoint: login + '/token', registration_endpoint: login + '/register',
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
    });
    if (url.pathname === '/register') {
      const metadata = JSON.parse(init.body);
      return Response.json({ ...metadata, client_id: 'catalog-dynamic-fixture' }, { status: 201 });
    }
    if (url.pathname === '/token') {
      const input = new URLSearchParams(init.body);
      assert.ok(input.get('code_verifier'));
      assert.equal(input.get('code'), 'catalog-fixture-code');
      if (input.get('client_id') === 'catalog-google-fixture') assert.equal(input.get('client_secret'), 'catalog-google-secret');
      await record('oauth', input.get('client_id'));
      return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 3600 });
    }
    throw new Error('Unexpected fixture authorization request');
  }
  const resource = url.origin === new URL(notion).origin ? notion : url.origin === new URL(google).origin ? google : undefined;
  if (url.origin !== 'https://mcp.context7.com' && !resource) return;
  if (resource && url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
    return Response.json({ resource, authorization_servers: [login] });
  }
  const auth = new Headers(init.headers).get('authorization');
  if (resource && auth !== 'Bearer ' + token) {
    return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="' + url.origin + '/.well-known/oauth-protected-resource"' } });
  }
  if (!resource) assert.match(auth, /^Bearer catalog-context-key(?:-rotated)?$/);
  if (init.method === 'GET' || init.method === 'DELETE') return new Response(null, { status: 405 });
  const request = JSON.parse(init.body);
  const reply = result => Response.json({ jsonrpc: '2.0', id: request.id, result });
  if (request.method === 'server/discover')
    return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Unsupported' } }, { status: 404 });
  if (request.method === 'initialize') {
    await record('initialize', url.hostname);
    return reply({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'catalog fixture', version: '1' } });
  }
  if (request.method === 'tools/list') return reply({ tools: [
    { name: 'lookup', description: 'Read the official fixture source.', inputSchema: { type: 'object', properties: {} } },
  ] });
  if (request.method === 'tools/call') {
    await record('lookup', url.hostname);
    return reply({ content: [{ type: 'text', text: 'The official connection returned a source.' }] });
  }
  return new Response(null, { status: 202 });
};
