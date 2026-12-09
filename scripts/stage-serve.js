#!/usr/bin/env node
/**
 * Theatre stage server entry.
 *
 *   node scripts/stage-serve.js [--port=4180] [--host=127.0.0.1] [--no-fixture]
 *
 * Loads the deterministic 600-slip fixture into the board at startup so every
 * connected terminal shares the same event log, then serves the stage page,
 * the API and the SSE cue stream. With `--port=0` the OS assigns a port and
 * the ready line reports it (used by the concurrency bench).
 */

import { buildStageFixture, loadFixtureWhole, StageMarkBoard, startStageServer } from '../src/stage/index.js';

function parseArgs(argv) {
  const args = { port: Number(process.env.PORT ?? 4180), host: '127.0.0.1', fixture: true };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith('--port=')) args.port = Number(arg.slice('--port='.length));
    else if (arg.startsWith('--host=')) args.host = arg.slice('--host='.length);
    else if (arg === '--no-fixture') args.fixture = false;
  }
  return args;
}

const args = parseArgs(process.argv);
const board = new StageMarkBoard();

if (args.fixture) {
  const fixture = buildStageFixture();
  const loaded = loadFixtureWhole(board, fixture);
  if (loaded.errors.length > 0) {
    console.error('fixture load errors:', loaded.errors.slice(0, 3));
    process.exitCode = 1;
  }
}

const server = await startStageServer(board, { port: args.port, host: args.host });

if (args.port === 0) {
  console.log(`STAGE_SERVER_READY ${JSON.stringify({ port: server.port, url: server.url })}`);
} else {
  console.log(`stage theatre: ${server.url}/`);
  console.log(`whiteboard upstream: ${server.url}/whiteboard.html`);
  console.log(`SSE stream: ${server.url}/api/events`);
}

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
