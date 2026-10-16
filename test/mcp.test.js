'use strict';
const assert = require('assert');
const { startMcpServer } = require('../src/mcp');

(async () => {
  const calls = [];
  const srv = await startMcpServer({
    token: 'tok', name: 'ghost-coder', version: '1',
    tools: [{ name: 'echo', description: 'd', inputSchema: { type: 'object' } }],
    handlers: {
      echo: async (a) => { calls.push(a); return { text: 'ok:' + a.x }; },
      boom: async () => { throw new Error('patladı'); },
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
  assert.strictEqual(r.status, 404, 'yanlış anahtar 404 olmalı (asla 401 değil: 401 Cursor\'da OAuth girişi tetikler)');
  r = await fetch(`${base}/mcp`, { method: 'POST', body: '{}' });
  assert.strictEqual(r.status, 404);
  r = await fetch(`${base}/.well-known/oauth-protected-resource`);
  assert.strictEqual(r.status, 404, 'OAuth keşfi yok');
  r = await post({ jsonrpc: '2.0', id: 7, method: 'ping' });
  assert.strictEqual(r.status, 200, 'header olmadan çalışmalı');
  r = await fetch(url + '/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'ping' }) });
  assert.strictEqual(r.status, 200, 'sondaki / sorun olmamalı');

  r = await fetch(url);
  assert.strictEqual(r.status, 405);

  await srv.close();
  console.log('MCP testleri geçti ✓');
})().catch((e) => { console.error(e); process.exit(1); });
