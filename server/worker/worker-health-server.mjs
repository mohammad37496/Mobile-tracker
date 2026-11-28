import { createServer } from 'node:http';
import { checkWorkerReadiness } from './schema-readiness.mjs';

export function createWorkerHealthServer(repository) {
  return createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    if (request.method === 'GET' && request.url === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"status":"ok"}');
      return;
    }
    if (request.method === 'GET' && request.url === '/readyz') {
      const readiness = await checkWorkerReadiness(repository);
      response.writeHead(readiness.ready ? 200 : 503, { 'content-type': 'application/json' });
      response.end(JSON.stringify(readiness.ready ? { status: 'ready' } : { status: 'not_ready', error: readiness.error }));
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{"error":"not_found"}');
  });
}
