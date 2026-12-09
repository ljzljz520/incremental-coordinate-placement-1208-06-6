import test from 'node:test';
import assert from 'node:assert/strict';

import { startStageServer } from '../src/stage/http.js';
import { StageMarkBoard } from '../src/stage/markboard.js';
import { encodeRecord, LABEL_PALETTE } from '../src/stage/protocol.js';
import { consumeSse } from '../src/stage/sse.js';

const pad3 = (n) => String(n).padStart(3, '0');

async function jsonFetch(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  return { status: response.status, body };
}

class Terminal {
  constructor(url) {
    this.url = url;
    this.abort = new AbortController();
    this.replica = new StageMarkBoard();
    this.seqs = [];
    this.hashes = new Map();
    this.hello = null;
    this.ready = this.#connect();
  }

  async #connect() {
    this.response = await fetch(`${this.url}/api/events`, { signal: this.abort.signal });
    this.streamDone = consumeSse(
      this.response,
      ({ event, data }) => {
        if (event === 'hello') {
          this.hello = data;
          return;
        }
        if (event === 'cue') {
          this.seqs.push(data.seq);
          this.hashes.set(data.seq, data.hash);
          this.replica.applyEvent(data.event);
        }
      },
      { signal: this.abort.signal },
    ).catch(() => {});
  }

  async waitHello(timeoutMs = 5000) {
    const started = Date.now();
    while (!this.hello) {
      if (Date.now() - started > timeoutMs) throw new Error('terminal never received hello');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async waitSeq(seq, timeoutMs = 5000) {
    const started = Date.now();
    while (this.replica.eventCount <= seq) {
      if (Date.now() - started > timeoutMs) {
        throw new Error(`terminal never reached seq ${seq} (now ${this.replica.eventCount - 1})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  async close() {
    this.abort.abort();
    try {
      await this.response?.body?.cancel();
    } catch {
      // The SSE reader owns the lock; abort settles its read.
    }
    await this.streamDone;
  }
}

function cueRoute(side, count) {
  return Array.from({ length: count }, (_, i) =>
    encodeRecord({
      kind: 'cue',
      route: side,
      side,
      markId: `${side}-${pad3(i + 1)}`,
      actor: `${side}侧演员${i + 1}`,
      color: LABEL_PALETTE[i % LABEL_PALETTE.length].hex,
      xMilli: (i - count / 2) * 10_000,
      yMilli: (i % 5) * 2_500,
    }),
  ).join('\n') + '\n';
}

test('server serves the stage page, lib modules and API health', async () => {
  const server = await startStageServer(new StageMarkBoard(), { port: 0 });
  try {
    const page = await fetch(`${server.url}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /舞台贴位/);
    assert.match(html, /stage-app\.js/);

    const appJs = await fetch(`${server.url}/stage-app.js`);
    assert.equal(appJs.status, 200);
    assert.match(appJs.headers.get('content-type'), /javascript/);

    const lib = await fetch(`${server.url}/lib/stage/index.js`);
    assert.equal(lib.status, 200);
    assert.match(lib.headers.get('content-type'), /javascript/);

    const whiteboard = await fetch(`${server.url}/whiteboard.html`);
    assert.equal(whiteboard.status, 200);
    assert.match(await whiteboard.text(), /白板定位台/);
    const boardApp = await fetch(`${server.url}/app.js`);
    assert.equal(boardApp.status, 200, 'whiteboard app assets are served at root');

    const health = await jsonFetch(`${server.url}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.events, 0);

    const missing = await fetch(`${server.url}/api/nope`);
    assert.equal(missing.status, 404);
    const traversal = await fetch(`${server.url}/lib/../package.json`);
    assert.notEqual(traversal.status, 200);
  } finally {
    await server.close();
  }
});

test('feed, state time-travel and structured revise/cancel API work', async () => {
  const board = new StageMarkBoard();
  const server = await startStageServer(board, { port: 0 });
  try {
    const feed = await jsonFetch(`${server.url}/api/feed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'left', chunk: cueRoute('L', 3) }),
    });
    assert.equal(feed.status, 200);
    assert.equal(feed.body.events.length, 3);
    assert.equal(feed.body.errors.length, 0);

    const state0 = await jsonFetch(`${server.url}/api/state?seq=0`);
    assert.equal(state0.body.scene.marks.length, 1);
    assert.equal(state0.body.scene.marks[0].key, 'L:L-001');
    const stateLatest = await jsonFetch(`${server.url}/api/state`);
    assert.equal(stateLatest.body.scene.marks.length, 3);

    const revise = await jsonFetch(`${server.url}/api/revise`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ side: 'L', markId: 'L-002', x: '12.5', y: '-3.2', color: '#D7263D' }),
    });
    assert.equal(revise.status, 200);
    assert.equal(revise.body.seq, 3);
    assert.equal(revise.body.hash, board.sceneHashAt(3));
    assert.equal(board.ticket('L', 'L-002').plan.xMilli, 12500);
    assert.equal(board.ticket('L', 'L-002').color, '#d7263d');

    const bad = await jsonFetch(`${server.url}/api/revise`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ side: 'L', markId: 'L-002', x: 'not-a-number' }),
    });
    assert.equal(bad.status, 400);

    const cancel = await jsonFetch(`${server.url}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ side: '左', markId: 'L-003' }),
    });
    assert.equal(cancel.status, 200);
    assert.equal(board.ticket('L', 'L-003').status, 'cancelled');

    const stateAfter = await jsonFetch(`${server.url}/api/state?seq=4`);
    assert.equal(stateAfter.body.scene.marks.find((m) => m.key === 'L:L-003').status, 'cancelled');
  } finally {
    await server.close();
  }
});

test('history endpoint replays the frozen log so a late replica can catch up', async () => {
  const board = new StageMarkBoard();
  const server = await startStageServer(board, { port: 0 });
  try {
    await jsonFetch(`${server.url}/api/feed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'left', chunk: cueRoute('L', 2) }),
    });
    await jsonFetch(`${server.url}/api/revise`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ side: 'L', markId: 'L-001', x: '11', y: '-2.5' }),
    });

    const history = await jsonFetch(`${server.url}/api/history`);
    assert.equal(history.status, 200);
    assert.equal(history.body.ok, true);
    assert.equal(history.body.seq, 2);
    assert.equal(history.body.events.length, 3);
    assert.deepEqual(history.body.events.map((e) => e.seq), [0, 1, 2]);
    assert.equal(history.body.hash, board.sceneHashAt());

    const lateReplica = new StageMarkBoard();
    for (const event of history.body.events) lateReplica.applyEvent(event);
    assert.equal(lateReplica.eventCount, 3);
    assert.equal(lateReplica.sceneHashAt(), board.sceneHashAt());
    assert.equal(lateReplica.ticket('L', 'L-001').plan.xMilli, 11_000);
  } finally {
    await server.close();
  }
});

test('SSE broadcasts each committed cue with the matching scene hash', async () => {
  const server = await startStageServer(new StageMarkBoard(), { port: 0 });
  const terminal = new Terminal(server.url);
  await terminal.ready;
  await terminal.waitHello();
  try {
    assert.ok(terminal.hello);
    assert.equal(terminal.hello.type, 'hello');
    const ack = await jsonFetch(`${server.url}/api/feed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'R', chunk: cueRoute('R', 1) }),
    });
    assert.equal(ack.body.seq, 0);
    await terminal.waitSeq(0);
    assert.deepEqual(terminal.seqs, [0]);
    assert.equal(terminal.hashes.get(0), ack.body.hash);
    assert.equal(terminal.replica.sceneHashAt(0), ack.body.hash);
  } finally {
    await terminal.close();
    await server.close();
  }
});

test('four terminals revising concurrently stay ordered and render identical scenes', async () => {
  const board = new StageMarkBoard();
  const server = await startStageServer(board, { port: 0 });
  const terminals = [];
  try {
    for (let t = 0; t < 4; t += 1) terminals.push(new Terminal(server.url));
    await Promise.all(terminals.map((t) => t.ready));
    await Promise.all(terminals.map((t) => t.waitHello()));

    // All four terminals are subscribed before the fixture cues land.
    const left = await jsonFetch(`${server.url}/api/feed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'left', chunk: cueRoute('L', 20) }),
    });
    const right = await jsonFetch(`${server.url}/api/feed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'right', chunk: cueRoute('R', 20) }),
    });
    assert.equal(left.body.events.length + right.body.events.length, 40);
    await Promise.all(terminals.map((t) => t.waitSeq(39)));

    // 4 terminals x 10 simultaneous revisions, each on its own mark subset.
    const revisions = [];
    for (let t = 0; t < 4; t += 1) {
      for (let r = 0; r < 10; r += 1) {
        const side = t % 2 === 0 ? 'L' : 'R';
        const mark = (t * 3 + r) % 10 + 1;
        revisions.push({ t, side, mark, r });
      }
    }
    await Promise.all(revisions.map(async (rev) => {
      const response = await fetch(`${server.url}/api/revise`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          side: rev.side,
          markId: `${rev.side}-${pad3(rev.mark)}`,
          x: String(100 + rev.r),
          y: String(-50 - rev.r),
        }),
      });
      const body = await response.json();
      assert.equal(response.status, 200, body.error);
      rev.seq = body.seq;
      rev.hash = body.hash;
    }));

    const finalSeq = 39 + revisions.length;
    await Promise.all(terminals.map((t) => t.waitSeq(finalSeq)));

    // Every terminal saw a contiguous, gap-free event sequence.
    const expectedSeqs = Array.from({ length: finalSeq + 1 }, (_, i) => i);
    for (const terminal of terminals) {
      assert.deepEqual(terminal.seqs, expectedSeqs);
      assert.equal(terminal.replica.eventCount, finalSeq + 1);
      assert.equal(terminal.replica.sceneHashAt(), board.sceneHashAt());
    }

    const state = await jsonFetch(`${server.url}/api/state`);
    assert.equal(state.body.hash, terminals[0].replica.sceneHashAt());
    assert.equal(board.eventCount, finalSeq + 1);

    // Every revise ack hash matches the hash the SSE replica reached at that seq.
    for (const rev of revisions) {
      const terminal = terminals[rev.t];
      assert.equal(terminal.hashes.get(rev.seq), rev.hash, `terminal ${rev.t} seq ${rev.seq}`);
    }
  } finally {
    await Promise.all(terminals.map((t) => t.close().catch(() => {})));
    await server.close();
  }
});
