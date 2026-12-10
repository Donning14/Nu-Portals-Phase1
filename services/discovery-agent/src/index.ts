import { createServer, type IncomingMessage } from 'node:http';
import { createDiscoveryAgentApp } from './app';

const secret = process.env.DISCOVERY_ASSERTION_SECRET;
if (!secret) {
  console.error('DISCOVERY_ASSERTION_SECRET is required');
  process.exit(1);
}

const app = createDiscoveryAgentApp({
  assertionSecret: secret,
  databaseUrl: process.env.DATABASE_URL,
});

const port = Number(process.env.PORT || 8788);

createServer(async (req, res) => {
  const request = await nodeToRequest(req);
  const response = await app.fetch(request);
  res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  res.end(Buffer.from(await response.arrayBuffer()));
}).listen(port, '0.0.0.0', () => {
  console.log(JSON.stringify({ service: 'discovery-agent', event: 'listen', port }));
});

async function nodeToRequest(req: IncomingMessage) {
  const host = req.headers.host || '127.0.0.1';
  const url = `http://${host}${req.url || '/'}`;
  const method = req.method || 'GET';
  const raw = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value) continue;
    headers.set(key, Array.isArray(value) ? value.join(', ') : value);
  }
  return new Request(url, { method, headers, body: raw ? new Uint8Array(raw) : undefined });
}

function readBody(req: IncomingMessage) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
