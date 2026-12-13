// OAuth and MCP transport boundary. Each authenticated JSON-RPC message, including
// the lifecycle, is signed before n8n forwards it to Matrix. Disabled until wired.
import { createServer } from 'node:http';
import { Readable } from 'node:stream';

export function createGatewayHandler({ issue, forward, resource, authorizationServer }) {
  if (!resource?.startsWith('https://') || !authorizationServer?.startsWith('https://'))
    throw new Error('https_metadata_required');
  return async function handle(request) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource')
      return Response.json({ resource, authorization_servers: [authorizationServer],
        bearer_methods_supported: ['header'], scopes_supported: ['mcp'] },
      { headers: { 'cache-control': 'no-store' } });
    if (url.pathname !== '/mcp') return new Response(null, { status: 404 });
    if (request.method === 'GET') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return new Response('Unsupported Media Type', { status: 415 });
    const bearer = /^Bearer ([A-Za-z0-9._-]+)$/.exec(request.headers.get('authorization') ?? '');
    if (!bearer) return new Response('Unauthorized', { status: 401 });
    let body;
    try {
      body = Buffer.from(await request.arrayBuffer());
      if (body.length === 0 || body.length > 131072) return new Response('Invalid body', { status: 413 });
    } catch { return new Response('Invalid body', { status: 400 }); }
    try {
      const proof = await issue(bearer[1], body);
      if (!proof) return new Response('Unauthorized', { status: 401 });
      const upstream = await forward(proof, body);
      const headers = new Headers({ 'cache-control': 'no-store', 'content-type': 'application/json' });
      if (upstream.headers.get('mcp-session-id')) headers.set('mcp-session-id', upstream.headers.get('mcp-session-id'));
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch { return new Response('Upstream unavailable', { status: 503 }); }
  };
}

export function createGatewayHttpServer(handler) {
  return createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of incoming) {
        length += chunk.length;
        if (length > 131072) { outgoing.writeHead(413); outgoing.end(); return; }
        chunks.push(chunk);
      }
      const response = await handler(new Request(new URL(incoming.url ?? '/', 'http://localhost'), {
        method: incoming.method,
        headers: incoming.headers,
        body: ['GET', 'HEAD'].includes(incoming.method ?? '') ? undefined : Buffer.concat(chunks),
      }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
      else outgoing.end();
    } catch { outgoing.writeHead(500); outgoing.end(); }
  });
}
