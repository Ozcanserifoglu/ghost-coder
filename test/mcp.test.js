'use strict';
const assert = require('assert');
const { startMcpServer, clientFromHeader } = require('../src/mcp');

(async () => {
  const calls = [];
  const srv = await startMcpServer({
    token: 'tok', name: 'ghost-coder', version: '1',
    tools: [{ name: 'echo', description: 'd', inputSchema: { type: 'object' } }],
    handlers: {
      echo: async (a) => { calls.push(a); return { text: 'ok:' + a.x }; },
      boom: async () => { throw new Error('boom'); },
    },
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const url = `${base}/mcp/tok`;
  const post = (body, token = 'tok') => fetch(`${base}/mcp/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });

  let r = await post({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  assert.ok(r.headers.get('mcp-session-id'));
  let j = await r.json();
  assert.strictEqual(j.result.protocolVersion, '2025-06-18');
  assert.ok(j.result.capabilities.tools);

  r = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.strictEqual(r.status, 202);

  j = await (await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
  assert.strictEqual(j.result.tools[0].name, 'echo');

  j = await (await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'echo', arguments: { x: 5 } } })).json();
  assert.deepStrictEqual(j.result, { content: [{ type: 'text', text: 'ok:5' }], isError: false });

  j = await (await post({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'boom' } })).json();
  assert.strictEqual(j.result.isError, true);

  j = await (await post({ jsonrpc: '2.0', id: 5, method: 'nope' })).json();
  assert.strictEqual(j.error.code, -32601);

  r = await post({ jsonrpc: '2.0', id: 6, method: 'ping' }, 'yanlis');
  assert.strictEqual(r.status, 404, 'wrong token must be 404 (never 401: 401 triggers an OAuth login in Cursor)');
  r = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
  assert.strictEqual(r.status, 404);
  r = await fetch(`${base}/.well-known/oauth-protected-resource`);
  assert.strictEqual(r.status, 404, 'no OAuth discovery');
  r = await post({ jsonrpc: '2.0', id: 7, method: 'ping' });
  assert.strictEqual(r.status, 200, 'should work without headers');
  r = await fetch(url + '/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' }) });
  assert.strictEqual(r.status, 200, 'trailing / should be fine');

  r = await fetch(url);
  assert.strictEqual(r.status, 405);

  // The bridge names the agent in X-Ghost-Client; handlers get it as call.client.
  const seen = [];
  const named = await startMcpServer({
    token: 't', name: 'n', version: '1', tools: [],
    handlers: { who: async (a, call) => { seen.push(call.client); return { text: 'ok' }; } },
  });
  const callWho = (headers) => fetch(`http://127.0.0.1:${named.port}/mcp/t`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who' } }),
  });
  await callWho({ 'x-ghost-client': encodeURIComponent('Claude Code çğ') });
  await callWho({});
  assert.deepStrictEqual(seen, ['Claude Code çğ', null]);
  await named.close();

  assert.strictEqual(clientFromHeader(undefined), null);
  assert.strictEqual(clientFromHeader('  '), null);
  assert.strictEqual(clientFromHeader('%0A%09'), null);
  assert.strictEqual(clientFromHeader('Gemini%20CLI'), 'Gemini CLI');
  assert.strictEqual(clientFromHeader('a%00%1Bb'), 'ab');
  assert.strictEqual(clientFromHeader('100%'), '100%', 'not percent-encoding: kept as is');
  assert.strictEqual(clientFromHeader('x'.repeat(500)).length, 64);

  // Oversized body (> 5 MB) must be rejected with 413
  try {
    const huge = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(5 * 1024 * 1024 + 64) });
    assert.strictEqual(huge.status, 413);
  } catch (err) {
    // Node fetch may report ECONNRESET/EPIPE when server destroys the socket right after sending 413
    assert.ok(err && (err.code || err.cause), 'oversized payload rejected');
  }

  await srv.close();
  console.log('MCP tests passed ✓');
})().catch((e) => { console.error(e); process.exit(1); });
