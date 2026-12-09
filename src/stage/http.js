/**
 * HTTP + SSE front door for the stage board.
 *
 *   GET  /api/health          - liveness + current seq/hash
 *   GET  /api/state?seq=N     - full top-view projection (optionally at a past seq)
 *   GET  /api/history         - frozen append-only event log for replica bootstrap
 *   POST /api/feed             - `{route, chunk}` or `{items:[{route,chunk}], flush}`
 *   POST /api/revise           - structured 改签 `{side, markId, x, y, color?}`
 *   POST /api/measure          - structured measured return
 *   POST /api/cancel           - structured 撤单
 *   GET  /api/events           - SSE stream of committed events + scene hashes
 *
 * The same server also serves the theatre page, the whiteboard page and the
 * `/lib/stage/*` ESM modules.
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, normalize, resolve, sep } from 'node:path';

import { StageMarkBoard, buildMessage } from './markboard.js';
import { sceneHash } from './scene.js';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const WEB_ASSETS = new Set([
  'stage.html', 'stage-app.js', 'stage.css',
  'index.html', 'app.js', 'styles.css',
]);
const LIB_ROOT = resolve(ROOT, 'src');
const FIXTURE_ROOT = resolve(ROOT, 'fixtures');

function json(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(payload);
}

function readBody(request, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        rejectPromise(new Error('request body too large'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text === '') return resolvePromise({});
      try {
        resolvePromise(JSON.parse(text));
      } catch (error) {
        rejectPromise(new Error(`invalid JSON body: ${error.message}`));
      }
    });
    request.on('error', rejectPromise);
  });
}

function resolveStatic(pathname) {
  if (pathname === '/' || pathname === '/stage' || pathname === '/stage.html') {
    return { file: join(ROOT, 'web', 'stage.html'), type: MIME['.html'] };
  }
  if (pathname === '/whiteboard' || pathname === '/whiteboard.html' || pathname === '/index.html') {
    return { file: join(ROOT, 'web', 'index.html'), type: MIME['.html'] };
  }

  const webMatch = /^\/(?:web\/)?([^/]+\.(?:html|js|css))$/.exec(pathname);
  if (webMatch && WEB_ASSETS.has(webMatch[1])) {
    return { file: join(ROOT, 'web', webMatch[1]), type: MIME[extname(webMatch[1])] ?? MIME['.js'] };
  }

  const libStageMatch = /^\/lib\/stage\/([^/]+\.js)$/.exec(pathname);
  if (libStageMatch) {
    const file = normalize(join(LIB_ROOT, 'stage', libStageMatch[1]));
    if (file.startsWith(resolve(LIB_ROOT, 'stage') + sep) && file.endsWith('.js')) {
      return { file, type: MIME['.js'] };
    }
  }

  const libMatch = /^\/lib\/([^/]+\.js)$/.exec(pathname);
  if (libMatch) {
    const file = normalize(join(LIB_ROOT, libMatch[1]));
    if (file.startsWith(LIB_ROOT + sep)) {
      return { file, type: MIME['.js'] };
    }
  }

  const fixtureMatch = /^\/fixtures\/([^/]+\.(?:json|txt))$/.exec(pathname);
  if (fixtureMatch) {
    const file = normalize(join(FIXTURE_ROOT, fixtureMatch[1]));
    if (file.startsWith(FIXTURE_ROOT + sep)) {
      return { file, type: MIME[extname(file)] ?? 'application/octet-stream' };
    }
  }

  return null;
}

export async function startStageServer(board = new StageMarkBoard(), options = {}) {
  const host = options.host ?? '127.0.0.1';
  const port = Number(options.port ?? process.env.PORT ?? 0);
  const clients = new Set();

  const unsubscribe = board.addListener((event) => {
    let hash;
    try {
      hash = board.sceneHashAt(event.seq);
    } catch {
      hash = null;
    }
    const frame = `event: cue\ndata: ${JSON.stringify({ type: 'cue', seq: event.seq, hash, event })}\n\n`;
    for (const client of clients) {
      try {
        client.response.write(frame);
      } catch {
        clients.delete(client);
      }
    }
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? host}`);
    const pathname = url.pathname;
    const recvPerf = performance.now();

    try {
      if (pathname === '/api/health' && request.method === 'GET') {
        return json(response, 200, {
          ok: true,
          events: board.eventCount,
          seq: board.eventCount - 1,
          hash: board.sceneHashAt(),
          recvPerf,
        });
      }

      if (pathname === '/api/state' && request.method === 'GET') {
        const seqParam = url.searchParams.get('seq');
        const seq = seqParam === null || seqParam === '' ? null : Number(seqParam);
        if (seq !== null && !Number.isInteger(seq)) {
          return json(response, 400, { ok: false, error: 'seq must be an integer' });
        }
        const scene = board.sceneAt(seq);
        return json(response, 200, { ok: true, seq: scene.seq, hash: sceneHash(scene), scene });
      }

      if (pathname === '/api/history' && request.method === 'GET') {
        return json(response, 200, {
          ok: true,
          seq: board.eventCount - 1,
          hash: board.sceneHashAt(),
          events: board.events,
        });
      }

      if (pathname === '/api/events' && request.method === 'GET') {
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        response.write(': stage-board stream open\n\n');
        const hello = JSON.stringify({
          type: 'hello',
          seq: board.eventCount - 1,
          hash: board.sceneHashAt(),
        });
        response.write(`event: hello\ndata: ${hello}\n\n`);

        const client = { response };
        clients.add(client);
        const heartbeat = setInterval(() => {
          try {
            response.write(': ping\n\n');
          } catch {
            // closed
          }
        }, 15_000);

        request.on('close', () => {
          clearInterval(heartbeat);
          clients.delete(client);
        });
        return;
      }

      if (pathname === '/api/feed' && request.method === 'POST') {
        const body = await readBody(request);
        let result;
        if (Array.isArray(body.items)) {
          result = board.feedMixed(body.items);
        } else if (typeof body.route === 'string' && typeof body.chunk === 'string') {
          result = board.feed(body.route, body.chunk);
        } else {
          return json(response, 400, { ok: false, error: 'expected {route, chunk} or {items:[{route,chunk}]}' });
        }
        if (body.flush === true) {
          const flushed = board.flush();
          result.events.push(...flushed.events);
          result.errors.push(...flushed.errors);
          result.records += flushed.records;
        }
        return json(response, 200, {
          ok: result.errors.length === 0,
          seq: board.eventCount - 1,
          hash: board.sceneHashAt(),
          recvPerf,
          ...result,
        });
      }

      if (['/api/revise', '/api/measure', '/api/cancel'].includes(pathname) && request.method === 'POST') {
        const kind = pathname.slice('/api/'.length);
        const body = await readBody(request);
        try {
          const message = buildMessage(kind, body);
          const event = board.applyMessage(message);
          return json(response, 200, {
            ok: true,
            seq: event.seq,
            routeSeq: event.routeSeq,
            hash: board.sceneHashAt(event.seq),
            recvPerf,
            event,
          });
        } catch (error) {
          return json(response, 400, { ok: false, error: error.message, name: error.name });
        }
      }

      if (request.method === 'GET') {
        const resolved = resolveStatic(pathname);
        if (resolved) {
          const body = await readFile(resolved.file);
          response.writeHead(200, {
            'content-type': resolved.type,
            'cache-control': 'no-store',
          });
          return response.end(body);
        }
      }

      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found\n');
    } catch (error) {
      if (!response.headersSent) {
        json(response, 400, { ok: false, error: error.message });
      } else {
        response.end();
      }
    }
  });

  await new Promise((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(port, host, () => resolvePromise());
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    board,
    port: actualPort,
    host,
    url,
    clients,
    close: async () => {
      unsubscribe();
      for (const client of clients) {
        try {
          client.response.end();
        } catch {
          // ignore
        }
      }
      clients.clear();
      await new Promise((resolvePromise) => server.close(resolvePromise));
    },
  };
}

/** Backwards-friendly name for the module export. */
export const createStageServer = startStageServer;
