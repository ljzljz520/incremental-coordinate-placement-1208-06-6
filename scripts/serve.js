#!/usr/bin/env node
/**
 * Demo server for the theatre stage marking sheet (downstream of the
 * whiteboard positioning bench). Serves the stage acceptance page at `/`,
 * the original whiteboard demo at `/whiteboard.html`, the `/lib/stage/*`
 * ESM modules, the fixture files and the JSON/SSE API.
 *
 * Run: npm run demo  -> http://127.0.0.1:4173/
 */

import {
  StageMarkBoard,
  buildStageFixture,
  loadFixtureWhole,
  startStageServer,
} from '../src/stage/index.js';

const port = Number(process.env.PORT ?? 4173);
const board = new StageMarkBoard();

const fixture = buildStageFixture();
const loaded = loadFixtureWhole(board, fixture);
if (loaded.errors.length > 0) {
  console.error('fixture load errors:', loaded.errors.slice(0, 3));
  process.exitCode = 1;
}

const server = await startStageServer(board, { port, host: '127.0.0.1' });

console.log(`stage marking sheet: ${server.url}/`);
console.log(`whiteboard bench:    ${server.url}/whiteboard.html`);
console.log(`SSE cue stream:      ${server.url}/api/events`);
console.log(`600-slip fixture:    ${fixture.expected.passed} passed / ${fixture.expected.failed} out of tolerance`);

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
