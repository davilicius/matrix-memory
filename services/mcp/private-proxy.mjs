// Private n8n HTTP Request hop. Listens on loopback only and never handles keys.
import http from 'node:http';
const socket = process.env.MATRIX_SOCKET;
const port = Number(process.env.MATRIX_PROXY_PORT);
if (process.env.MATRIX_PROXY_ENABLED !== 'true' || !socket ||
    !Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('private_proxy_disabled');
const server = http.createServer((incoming, outgoing) => {
  if (incoming.method !== 'POST' || incoming.url !== '/mcp') {
    outgoing.writeHead(404); outgoing.end(); return;
  }
  if (!/^Bearer [A-Za-z0-9._-]+$/.test(incoming.headers.authorization ?? '')) {
    outgoing.writeHead(401); outgoing.end(); return;
  }
  let size = 0;
  const upstream = http.request({ socketPath: socket, path: '/mcp', method: 'POST',
    headers: { 'content-type': 'application/json',
      'authorization': incoming.headers.authorization,
      'accept': incoming.headers.accept ?? 'application/json',
      'mcp-protocol-version': incoming.headers['mcp-protocol-version'] ?? '2025-11-25' } },
  response => { outgoing.writeHead(response.statusCode, response.headers); response.pipe(outgoing); });
  upstream.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(503); outgoing.end(); });
  incoming.on('data', chunk => {
    size += chunk.length;
    if (size > 131072) { upstream.destroy(); incoming.destroy(); }
    else upstream.write(chunk);
  });
  incoming.on('end', () => upstream.end());
});
server.listen(port, '127.0.0.1');
process.once('SIGTERM', () => server.close());
