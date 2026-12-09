import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { RecordFragmentStream, RouteMux } from '../src/stage/fragment-stream.js';
import { parseRecord } from '../src/stage/protocol.js';
import {
  everySingleCut,
  buildMixedFeed,
  randomChunks,
} from '../src/stage/cut.js';
import { StageMarkBoard } from '../src/stage/markboard.js';
import {
  equivalenceReport,
  runMixedTrial,
  exhaustiveCutEquivalence,
} from '../src/stage/equivalence.js';
import { buildStageFixture } from '../src/stage/fixture.js';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/stage-slips-600.json', import.meta.url)),
);

const SENSITIVE_LEFT = [
  'L|CUE L-01 林夏 左 #D7263D -12.5 3.25\n',
  'L|CUE L-02 王芳 左 #2A4D8F 2.05 -0.75\n',
  'L|MEASURE L-01 -12.49 3.21;\n',
  'L|CANCEL L-02\n',
].join('');

const SENSITIVE_RIGHT = [
  'R|CUE R-01 林夏 右 #1B998B 8.0 -4.5\n',
  'R|CUE R-02 陈默 右 #E0A100 1.2345 -2.6755\n',
  'R|REVISE R-01 8.25 -4.4 #6A4C93\n',
  'R|MEASURE R-02 1.235 -2.676\n',
  'R|CANCEL R-01\n',
].join('');

test('RecordFragmentStream confirms only at record terminators', () => {
  const stream = new RecordFragmentStream();
  assert.deepEqual(stream.push('L|CUE L-01 林夏 L #fff 1 2\n'), ['L|CUE L-01 林夏 L #fff 1 2']);
  assert.deepEqual(stream.push('R|CUE R-01 王芳 R #000 3 '), []);
  assert.equal(stream.pending, 'R|CUE R-01 王芳 R #000 3 ');
  assert.deepEqual(stream.push('4;\n'), ['R|CUE R-01 王芳 R #000 3 4']);
  assert.equal(stream.pending, '');
});

test('cuts inside minus sign, decimal point and actor name stay pending then reassemble', () => {
  const stream = new RecordFragmentStream();
  const seen = [];
  for (const chunk of ['L|CUE L-1 林', '夏 L #D7263D -1', '.', '25 3', '.', '5\n']) {
    seen.push(...stream.push(chunk));
  }
  assert.equal(seen.length, 1);
  const record = parseRecord(seen[0], { route: 'L' });
  assert.equal(record.actor, '林夏');
  assert.equal(record.xMilli, -1250);
  assert.equal(record.yMilli, 3500);
  assert.deepEqual(stream.end(), { unconfirmed: '' });
});

test('every single cut of a sensitive route string yields the same records', () => {
  const text = SENSITIVE_LEFT;
  const expected = text.split(/[\r\n;]+/).filter((s) => s.trim() !== '');
  for (const [prefix, suffix] of everySingleCut(text)) {
    const stream = new RecordFragmentStream();
    const records = [...stream.push(prefix), ...stream.push(suffix), ...stream.flushPending()];
    assert.deepEqual(records, expected, `cut of ${JSON.stringify(prefix.slice(-8))} | ${JSON.stringify(suffix.slice(0, 8))}`);
  }
});

test('end never confirms an unterminated tail and rejects later pushes', () => {
  const stream = new RecordFragmentStream();
  stream.push('A\nB');
  assert.deepEqual(stream.end(), { unconfirmed: 'B' });
  assert.throws(() => stream.push('C\n'), /closed/);
});

test('RouteMux keeps two channels independent under interleaved chunks', () => {
  const mux = new RouteMux();
  const out = [];
  out.push(...mux.feed('left', SENSITIVE_LEFT.slice(0, 30)));
  out.push(...mux.feed('right', SENSITIVE_RIGHT.slice(0, 25)));
  out.push(...mux.feed('L', SENSITIVE_LEFT.slice(30, 60)));
  out.push(...mux.feed('R', SENSITIVE_RIGHT.slice(25, 70)));
  out.push(...mux.feed('左', SENSITIVE_LEFT.slice(60)));
  out.push(...mux.feed('右', SENSITIVE_RIGHT.slice(70)));
  out.push(...mux.flushAll());
  const byRoute = { L: out.filter((r) => r.route === 'L').map((r) => r.text), R: out.filter((r) => r.route === 'R').map((r) => r.text) };
  const refL = SENSITIVE_LEFT.split(/[\r\n;]+/).filter((s) => s.trim() !== '');
  const refR = SENSITIVE_RIGHT.split(/[\r\n;]+/).filter((s) => s.trim() !== '');
  assert.deepEqual(byRoute.L, refL);
  assert.deepEqual(byRoute.R, refR);
});

test('exhaustive cut-position pairs on two mixed routes equal whole-string processing', () => {
  const result = exhaustiveCutEquivalence(SENSITIVE_LEFT, SENSITIVE_RIGHT);
  assert.equal(result.ok, true, JSON.stringify(result.failures));
  assert.ok(result.trials > 100);
});

test('random arbitrary cuts with mixed interleaving match per-route whole processing', () => {
  for (const seed of [1, 7, 42, 20261209]) {
    const trial = runMixedTrial(SENSITIVE_LEFT, SENSITIVE_RIGHT, { seed, minLen: 1, maxLen: 5 });
    assert.equal(trial.ok, true, `seed ${seed}: ${JSON.stringify(trial.differences.slice(0, 2))}`);
    assert.equal(trial.errors.length, 0);
    // Cancel order is part of the compared signature sequence.
    const cancelsL = trial.actual.L.filter((s) => s[0] === 'cancel').map((s) => s[1]);
    const cancelsR = trial.actual.R.filter((s) => s[0] === 'cancel').map((s) => s[1]);
    assert.deepEqual(cancelsL, ['L-02']);
    assert.deepEqual(cancelsR, ['R-01']);
  }
});

test('randomChunks partition the text losslessly even at one-character cuts', () => {
  const text = '负号 -12.5 小数 2.05 姓名 林夏\n';
  const chunks = randomChunks(text, { seed: 3, minLen: 1, maxLen: 1 });
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.length === text.length);
});

test('the 600-slip fixture passes the seeded mixed equivalence at many cut scales', () => {
  const report = equivalenceReport(fixture.routes.left, fixture.routes.right, {
    seeds: [11, 22, 33, 44],
    minLen: 1,
    maxLen: 24,
  });
  assert.equal(report.ok, true, JSON.stringify(report.trials.find((t) => !t.ok)?.differences?.slice(0, 2)));
  for (const trial of report.trials) {
    assert.equal(trial.errorCount, 0);
    assert.equal(trial.eventCount, 1248);
  }
});

test('mixed feed emits events streaming through the listener before flush', () => {
  const board = new StageMarkBoard();
  const seen = [];
  board.addListener((event) => seen.push(`${event.kind}:${event.markId}`));
  const items = buildMixedFeed(SENSITIVE_LEFT, SENSITIVE_RIGHT, { seed: 5, minLen: 3, maxLen: 6 });
  board.feedMixed(items);
  // Every complete record terminator triggers an event as chunks arrive.
  assert.ok(seen.includes('cue:L-01'));
  assert.ok(seen.includes('cancel:L-02'));
  assert.ok(seen.includes('cancel:R-01'));
  board.flush();
  assert.equal(board.eventCount, 9);
});
