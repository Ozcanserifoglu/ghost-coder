'use strict';

// Dependency-free, minimal "Streamable HTTP" MCP server.
// Uses POST + JSON responses only (no SSE); Cursor's MCP client works with this.

const http = require('http');
const crypto = require('crypto');

const MAX_BODY = 5 * 1024 * 1024;
const CLIENT_HEADER = 'x-ghost-client';

function constantTimeEquals(a, b) {
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * The agent's name (MCP clientInfo.name) that the Ghost Coder bridge sends in the X-Ghost-Client header,
 * percent-encoded. Untrusted: control characters are dropped and it is cut to 64 characters. Same rules as
 * McpServer.ClientFromHeader in the Visual Studio extension.
 */
function clientFromHeader(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let s = value.trim();
  try { s = decodeURIComponent(s); } catch (_) { /* not percent-encoded: keep as is */ }
  // eslint-disable-next-line no-control-regex
  s = s.trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 64).trim();
  return s || null;
}

function startMcpServer({ token, port = 0, name, version, tools, handlers, instructions, log = () => {} }) {
  const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

  async function handle(m, call) {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid Request');
    if (m.id === undefined || m.id === null) return null; // notification (e.g. notifications/initialized)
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
          out = await h(params.arguments || {}, call);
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
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(JSON.stringify(obj));
  };

  const server = http.createServer(async (req, res) => {
    try {
      // The secret lives in the URL path (/mcp/<token>). Never return 401: MCP clients read 401 as
      // "OAuth login required" and prompt the user to authenticate.
      const pathname = (req.url || '').split('?')[0].replace(/\/+$/, '');
      if (!constantTimeEquals(pathname, `/mcp/${token}`)) {
        log(`${req.method} ${pathname.startsWith('/mcp/') ? '/mcp/<wrong-token>' : pathname} -> 404`);
        res.writeHead(404, { 'X-Content-Type-Options': 'nosniff' }); res.end(); return;
      }
      if (req.method === 'GET') { res.writeHead(405, { Allow: 'POST', 'X-Content-Type-Options': 'nosniff' }); res.end(); return; }
      if (req.method === 'DELETE') { res.writeHead(200, { 'X-Content-Type-Options': 'nosniff' }); res.end(); return; }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST', 'X-Content-Type-Options': 'nosniff' }); res.end(); return; }

      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_BODY) {
          res.writeHead(413, { 'X-Content-Type-Options': 'nosniff' });
          res.end();
          req.destroy();
          return;
        }
        chunks.push(buf);
      }
      const body = Buffer.concat(chunks, totalBytes).toString('utf8');
      let msg;
      try { msg = JSON.parse(body); } catch (_) { send(res, 400, rpcError(null, -32700, 'Parse error')); return; }

      const call = { client: clientFromHeader(req.headers[CLIENT_HEADER]) };
      const batch = Array.isArray(msg);
      const out = [];
      for (const m of batch ? msg : [msg]) {
        const r = await handle(m, call);
        if (r) out.push(r);
      }
      if (!out.length) { res.writeHead(202); res.end(); return; }
      const isInit = !batch && msg.method === 'initialize';
      send(res, 200, batch ? out : out[0], isInit ? { 'Mcp-Session-Id': crypto.randomUUID() } : {});
    } catch (err) {
      try { send(res, 500, rpcError(null, -32603, String(err && err.message || err))); } catch (_) { /* ignore */ }
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({ port: server.address().port, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

module.exports = { startMcpServer, clientFromHeader };
