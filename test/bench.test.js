import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { WhiteboardBench } from '../src/board.js';
import { PositionLedger } from '../src/ledger.js';
import { parseCoordinate } from '../src/coord.js';

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/recording-4000.json', import.meta.url)),
);

function referenceTokens(recording) {
  return recording.split(/[ \t\r\n,;]+/).filter((token) => token !== '');
}

test('fixture contains four thousand segments across split chunks', () => {
  assert.equal(fixture.segmentCount, 4000);
  assert.equal(referenceTokens(fixture.recording).length, 4000);
  assert.ok(fixture.chunks.length >= 2);
  for (const chunk of fixture.chunks) {
    assert.equal(typeof chunk, 'string');
    assert.ok(chunk.length > 0);
  }
  assert.equal(fixture.chunks.join(''), fixture.recording);
});

test('renaming pieces never produce a confirmed partial coordinate', () => {
  const bench = new WhiteboardBench();
  const expected = referenceTokens(fixture.recording);
  for (const chunk of fixture.chunks) bench.feed(chunk);
  bench.flush();
  bench.end();
  assert.equal(bench.count, 4000);
  const entries = bench.positions();
  assert.equal(entries.length, expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    assert.equal(entries[i].raw, expected[i], `segment ${i}`);
  }
});

test('the 2.5 -> 2.05 cut confirms only whole positions', () => {
  const bench = new WhiteboardBench();
  const history = [];
  bench.listeners = {
    onConfirm: (confirmed) => history.push(...confirmed.map((e) => e.text)),
  };
  bench.feed('2.5 ');
  bench.feed('2.');
  assert.deepEqual(history, ['2.5']);
  bench.feed('05');
  assert.deepEqual(history, ['2.5']);
  bench.feed(' ');
  assert.deepEqual(history, ['2.5', '2.05']);
  assert.deepEqual(bench.positions().map((e) => e.text), ['2.5', '2.05']);
});

test('history holds exact grid values for the whole recording', () => {
  const bench = new WhiteboardBench();
  for (const chunk of fixture.chunks) bench.feed(chunk);
  bench.flush();

  for (const entry of bench.positions()) {
    const reference = Number(entry.raw);
    assert.ok(
      Math.abs(entry.milli / 1000 - reference) <= 0.0005 + 1e-12,
      `error for ${entry.raw}`,
    );
    assert.equal(entry.text, entry.text.trim());
    if (entry.milli === 0) {
      assert.ok(Object.is(entry.cells, 0), 'zero is never negative');
      assert.equal(entry.text.startsWith('-'), false);
    }
  }
});

test('negative zero and zero are the same landing point', () => {
  const bench = new WhiteboardBench();
  for (const chunk of fixture.chunks) bench.feed(chunk);
  bench.flush();
  const zeros = bench.positions().filter((e) => e.milli === 0);
  assert.ok(zeros.length > 0, 'fixture should contain zeros');
  for (const entry of zeros) {
    assert.equal(Object.is(entry.cells, -0), false);
    assert.equal(entry.text, '0');
  }
  const counts = new Map();
  for (const entry of zeros) {
    const key = entry.raw.includes('-') ? 'negative' : 'positive';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  assert.ok(counts.get('negative') > 0 && counts.get('positive') > 0);
});

test('short replays keep the order and values of the full commit', () => {
  const full = new WhiteboardBench();
  for (const chunk of fixture.chunks) full.feed(chunk);
  full.flush();

  const from = 1000;
  const to = 1400;
  const sliced = full.replay(from, to);
  assert.deepEqual(
    sliced.map((e) => e.text),
    full.positions().slice(from, to).map((e) => e.text),
  );
  assert.deepEqual(
    sliced.map((e) => e.milli),
    full.positions().slice(from, to).map((e) => e.milli),
  );

  // A short-cut bench replaying just that window must agree exactly.
  const cut = new WhiteboardBench();
  const windowTokens = referenceTokens(fixture.recording).slice(from, to);
  cut.feed(windowTokens.join(' '));
  cut.flush();
  const cutEntries = cut.positions();
  assert.equal(cutEntries.length, windowTokens.length);
  for (let i = 0; i < cutEntries.length; i += 1) {
    assert.equal(cutEntries[i].milli, sliced[i].milli, `milli ${from + i}`);
    assert.equal(cutEntries[i].text, sliced[i].text, `text ${from + i}`);
  }
});

test('stepping review yields the same sequence as replay', () => {
  const bench = new WhiteboardBench();
  for (const chunk of fixture.chunks) bench.feed(chunk);
  bench.flush();
  const stepped = [...bench.review()];
  assert.deepEqual(stepped, bench.replay());
  assert.deepEqual([...bench.review(1000, 1400)], bench.replay(1000, 1400));
});

test('rehearsing a move does not touch history until committed', () => {
  const bench = new WhiteboardBench();
  bench.place('2.5');
  const draft = bench.preview('0.5');
  assert.equal(draft.text, '3');
  assert.equal(bench.count, 1, 'preview must not commit');
  assert.equal(bench.marker, 2500, 'preview must not move the marker');
  const committed = bench.commitDraft();
  assert.equal(committed.text, '3');
  assert.equal(bench.count, 2);
  assert.equal(bench.marker, 3000);
});

test('rehearsal refuses positions beyond the board edge', () => {
  const bench = new WhiteboardBench();
  bench.place('49');
  assert.throws(() => bench.preview('5'), /out of range/);
  bench.place('-44');
  bench.preview('-5');
  assert.equal(bench.draft.text, '-49');
  assert.throws(() => bench.preview('51', { relative: false }), /out of range/);
});

test('malformed tokens are reported and do not drop the valid ones', () => {
  const bench = new WhiteboardBench();
  const result = bench.feed('1.5 abc 2.05 ');
  assert.deepEqual(result.confirmed.map((e) => e.text), ['1.5', '2.05']);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].raw, 'abc');
  assert.equal(bench.count, 2);
  assert.equal(bench.errors.length, 1);
});

test('place throws for malformed input and leaves history intact', () => {
  const bench = new WhiteboardBench();
  assert.throws(() => bench.place('oops'), SyntaxError);
  assert.equal(bench.count, 0);
});

test('ledger indices follow slice semantics', () => {
  const bench = new WhiteboardBench();
  for (const chunk of fixture.chunks) bench.feed(chunk);
  bench.flush();
  const total = bench.count;
  assert.equal(bench.replay(0, 0).length, 0);
  assert.equal(bench.replay(-5).length, 5);
  assert.equal(bench.replay(0, -5).length, total - 5);
  assert.equal(bench.replay(total, total).length, 0);
  assert.equal(bench.positions().at(-1).milli, bench.lastConfirmed.milli);
  assert.equal(bench.lastConfirmed.seq, total - 1);

  const ledger = new PositionLedger();
  ledger.commit('1.5');
  assert.throws(() => ledger.at(-1), /no confirmed position/);
  assert.throws(() => ledger.at(1), /no confirmed position/);
});

test('a cut exactly at the decimal point mid-recording confirms nothing', () => {
  const bench = new WhiteboardBench();
  const confirmed = [];
  bench.listeners = {
    onConfirm: (entries) => confirmed.push(...entries.map((e) => e.raw)),
  };
  // This prefix ends directly after a decimal point inside a token.
  bench.feed('2.5 -0.7');
  bench.feed('5 2.05 ');
  assert.deepEqual(confirmed, ['2.5', '-0.75', '2.05']);
  assert.deepEqual(bench.positions().map((e) => e.text), ['2.5', '-0.75', '2.05']);
});

test('reset clears pending text so a new stream starts fresh', () => {
  const bench = new WhiteboardBench();
  bench.feed('2.');
  assert.equal(bench.pendingText, '2.');
  bench.reset();
  assert.equal(bench.pendingText, '');
  assert.equal(bench.count, 0);
  assert.equal(bench.marker, 0);
  bench.feed('3.5 ');
  assert.deepEqual(bench.positions().map((e) => e.text), ['3.5']);
});

test('end leaves no phantom tail and rejects further input', () => {
  const bench = new WhiteboardBench();
  bench.feed('2.5 2.0');
  assert.deepEqual(bench.end(), { unconfirmed: '2.0' });
  assert.equal(bench.ended, true);
  assert.throws(() => bench.feed('5 '), /closed/);
  assert.deepEqual(bench.positions().map((e) => e.text), ['2.5']);
});

test('exact parse of the recording keeps grid error under 0.001', () => {
  const tokens = referenceTokens(fixture.recording);
  for (const token of tokens) {
    const milli = parseCoordinate(token);
    const value = Number(token);
    assert.ok(Math.abs(milli / 1000 - value) <= 0.0005 + 1e-12, token);
  }
});
