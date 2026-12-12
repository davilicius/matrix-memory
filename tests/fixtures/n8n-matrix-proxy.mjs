// Runs beside official n8n inside its network-none container. It has no key.
import http from 'node:http';
import { appendFileSync } from 'node:fs';

const socket = '/run/matrix4/matrix-dev-es.sock';
const count = '/run/matrix4/n8n-forwarded.count';
http.createServer((incoming, outgoing) => {
  if (incoming.method !== 'POST' || incoming.url !== '/mcp') {
    outgoing.writeHead(404); outgoing.end(); return;
  }
  const upstream = http.request({ socketPath: socket, path: '/mcp', method: 'POST',
    headers: incoming.headers }, response => {
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  upstream.on('error', () => { outgoing.writeHead(502); outgoing.end(); });
  upstream.on('close', () => appendFileSync(count, '1\n'));
  incoming.pipe(upstream);
}).listen(8080, '127.0.0.1', () => process.stdout.write('PROXY_READY\n'));
