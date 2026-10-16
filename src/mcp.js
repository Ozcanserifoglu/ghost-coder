'use strict';

// Bağımlılıksız, minimal "Streamable HTTP" MCP sunucusu.
// Sadece POST + JSON yanıt kullanır (SSE yok); Cursor'ın MCP istemcisi bununla çalışır.

const http = require('http');
const crypto = require('crypto');

const MAX_BODY = 5 * 1024 * 1024;

function startMcpServer({ token, port = 0, name, version, tools, handlers, instructions, log = () => {} }) {
  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(m) {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid Request');
    if (m.id === undefined || m.id === null) return null; // bildirim (örn. notifications/initialized)
    const params = m.params || {};
    log(`${m.method}${m.method === 'tools/call' ? ` ${params.name}` : ''}`);
    switch (m.method) {
      case 'initialize':
        return {
          jsonrpc: '2.0',
          id: m.id,
          result: {
            protocolVersion: params.protocolVersion || '2025-03-26',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name, version },
            ...(instructions ? { instructions } : {}),
          },
        };
      case 'ping':
        return { jsonrpc: '2.0', id: m.id, result: {} };
      case 'tools/list':
        return { jsonrpc: '2.0', id: m.id, result: { tools } };
      case 'tools/call': {
        const h = handlers[params.name];
        if (!h) return rpcError(m.id, -32602, `Unknown tool: ${params.name}`);
        let out;
        try {
          out = await h(params.arguments || {});
        } catch (err) {
          out = { text: `Error: ${err && err.message ? err.message : err}`, isError: true };
        }
        return {
          jsonrpc: '2.0',
          id: m.id,
          result: { content: [{ type: 'text', text: out.text }], isError: !!out.isError },
        };
      }
      default:
        return rpcError(m.id, -32601, `Method not found: ${m.method}`);
    }
  }

  const send = (res, status, obj, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(obj));
  };

  const server = http.createServer(async (req, res) => {
    try {
      // Gizli anahtar adresin içinde (/mcp/<token>). Asla 401 dönmüyoruz: MCP istemcileri 401'i
      // "OAuth girişi gerekiyor" diye yorumlayıp kullanıcıdan giriş istiyor.
      const pathname = (req.url || '').split('?')[0].replace(/\/+$/, '');
      if (pathname !== `/mcp/${token}`) {
        log(`${req.method} ${pathname.startsWith('/mcp/') ? '/mcp/<yanlış-anahtar>' : pathname} -> 404`);
        res.writeHead(404); res.end(); return;
      }
      if (req.method === 'GET') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
      if (req.method === 'DELETE') { res.writeHead(200); res.end(); return; }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }

      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > MAX_BODY) { res.writeHead(413); res.end(); return; }
      }
      let msg;
      try { msg = JSON.parse(body); } catch (_) { send(res, 400, rpcError(null, -32700, 'Parse error')); return; }

      const batch = Array.isArray(msg);
      const out = [];
      for (const m of batch ? msg : [msg]) {
        const r = await handle(m);
        if (r) out.push(r);
      }
      if (!out.length) { res.writeHead(202); res.end(); return; }
      const isInit = !batch && msg.method === 'initialize';
      send(res, 200, batch ? out : out[0], isInit ? { 'Mcp-Session-Id': crypto.randomUUID() } : {});
    } catch (err) {
      try { send(res, 500, rpcError(null, -32603, String(err && err.message || err))); } catch (_) { /* yoksay */ }
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({ port: server.address().port, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

module.exports = { startMcpServer };
