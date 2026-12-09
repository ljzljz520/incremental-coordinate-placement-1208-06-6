#!/usr/bin/env node
/**
 * Minimal static server for the browser demo. Serves `web/` plus the library
 * files under `src/` (mapped to `/lib/`), and refuses every other path.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));

const WEB_FILES = new Set(['index.html', 'app.js', 'styles.css']);
const LIB_FILES = new Set([
  'index.js',
  'board.js',
  'coord.js',
  'ledger.js',
  'stream.js',
]);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function resolvePath(pathname) {
  if (pathname === '/' || pathname === '/index.html') {
    return join(root, 'web', 'index.html');
  }
  const webMatch = /^\/web\/([^/]+)$/.exec(pathname);
  if (webMatch && WEB_FILES.has(webMatch[1])) {
    return join(root, 'web', webMatch[1]);
  }
  const libMatch = /^\/lib\/([^/]+)$/.exec(pathname);
  if (libMatch && LIB_FILES.has(libMatch[1])) {
    return join(root, 'src', normalize(libMatch[1]));
  }
  return null;
}

const port = Number(process.env.PORT ?? 4173);

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host}`);
  const file = resolvePath(url.pathname);

  if (file === null) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found\n');
    return;
  }

  try {
    const body = await readFile(file);
    response.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    response.end(body);
  } catch {
    response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('server error\n');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`whiteboard demo: http://127.0.0.1:${port}/`);
});
