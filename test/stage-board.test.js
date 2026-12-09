import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { StageMarkBoard } from '../src/stage/markboard.js';
import {
  buildStageFixture,
  loadFixtureWhole,
} from '../src/stage/fixture.js';
import { buildMixedFeed } from '../src/stage/cut.js';
import { projectScene, sceneHash } from '../src/stage/scene.js';
import { deviationBetween, verifyBatch } from '../src/stage/verify.js';

const fixtureFile = JSON.parse(
  readFileSync(new URL('../fixtures/stage-slips-600.json', import.meta.url)),
);
const fixture = buildStageFixture();

function mixedBoard(seed = 20261209) {
  const board = new StageMarkBoard();
  const feed = buildMixedFeed(fixture.routes.left, fixture.routes.right, {
    seed, minLen: 1, maxLen: 10,
  });
  const result = board.feedMixed(feed);
  const flushed = board.flush();
  assert.equal(result.errors.length + flushed.errors.length, 0);
  return board;
}

test('the generated fixture file matches the in-code builder manifest', () => {
  assert.equal(fixtureFile.expected.total, 600);
  assert.equal(fixtureFile.expected.passed, fixture.expected.passed);
  assert.equal(fixtureFile.expected.failed, fixture.expected.failed);
  assert.equal(fixtureFile.routes.left, fixture.routes.left);
  assert.equal(fixtureFile.routes.right, fixture.routes.right);
  assert.equal(fixtureFile.returns.length, 600);
});

test('600 shuffled slips all verify against the 1 cm threshold with manifest verdicts', () => {
  const board = mixedBoard();
  assert.equal(board.eventCount, 1248);
  const rows = board.rows();
  assert.equal(rows.length, 600);

  for (const row of rows) {
    const expected = fixture.expected.slips[row.key];
    assert.ok(expected, `manifest has ${row.key}`);
    assert.equal(row.pass, expected.pass, `${row.key} pass`);
    assert.equal(row.deviationMc, expected.deviationMc, `${row.key} deviation`);
    assert.ok(Number.isInteger(row.planXMilli) && Number.isInteger(row.measuredXMilli));
  }

  const summary = board.summary();
  assert.equal(summary.passed, fixture.expected.passed);
  assert.equal(summary.failed, fixture.expected.failed);
  assert.equal(summary.passed + summary.failed, 600);
  assert.equal(summary.cancelled, 12);
  assert.equal(summary.bySide.L.total, 300);
  assert.equal(summary.bySide.R.total, 300);
});

test('the 1 cm boundary is inclusive and exact integer math decides it', () => {
  const plan = { xMilli: 0, yMilli: 0 };
  const exactlyOneCm = deviationBetween(plan, { xMilli: 1000, yMilli: 0 });
  assert.equal(exactlyOneCm.pass, true);
  assert.equal(exactlyOneCm.deviationText, '1');

  const justOver = deviationBetween(plan, { xMilli: 1001, yMilli: 0 });
  assert.equal(justOver.pass, false);

  const diagonal = deviationBetween(plan, { xMilli: 707, yMilli: 707 });
  assert.equal(diagonal.pass, true); // sqrt(2)*707 ≈ 999.85 mc

  const diagonalOver = deviationBetween(plan, { xMilli: 708, yMilli: 708 });
  assert.equal(diagonalOver.pass, false);
});

test('verifyBatch is independent of return order and keys by side+markId', () => {
  const board = mixedBoard();
  const plans = new Map(board.listTickets().map((t) => [t.key, t]));
  const shuffled = fixture.returns.slice().reverse();
  const a = verifyBatch(plans, fixture.returns);
  const b = verifyBatch(plans, shuffled);
  assert.equal(a.rows.length, 600);
  assert.equal(b.rows.length, 600);
  assert.equal(a.summary.passed, b.summary.passed);
  assert.equal(a.summary.failed, b.summary.failed);
  // Same key -> same verdict regardless of position in the batch.
  const byKeyA = new Map(a.rows.map((r) => [r.key, r.pass]));
  for (const row of b.rows) {
    assert.equal(row.pass, byKeyA.get(row.key));
  }
});

test('same actor name on both wings keeps marks, colours and coordinates independent', () => {
  const board = new StageMarkBoard();
  board.ingestRecord('L|CUE DUP-1 同名演员 左 #D7263D 12.5 -3.2');
  board.ingestRecord('R|CUE DUP-1 同名演员 右 #2A4D8F -8.0 4.5');
  board.ingestRecord('L|MEASURE DUP-1 12.6 -3.1');
  board.ingestRecord('R|MEASURE DUP-1 -8.4 4.5');

  const left = board.ticket('L', 'DUP-1');
  const right = board.ticket('R', 'DUP-1');
  assert.equal(left.key, 'L:DUP-1');
  assert.equal(right.key, 'R:DUP-1');
  assert.equal(left.color, '#d7263d');
  assert.equal(right.color, '#2a4d8f');
  assert.equal(left.plan.xMilli, 12500);
  assert.equal(right.plan.xMilli, -8000);
  assert.equal(left.measurement.pass, true); // sqrt(100²+100²) mc ≈ 0.14 cm
  assert.equal(right.measurement.pass, true); // 400 mc = 0.4 cm
  // The two rows are distinct and independently scoped.
  const rows = board.rows();
  assert.deepEqual(rows.map((r) => r.key).sort(), ['L:DUP-1', 'R:DUP-1']);
  assert.equal(rows[0].side, 'L');
  assert.equal(rows[1].side, 'R');

  // Revising the left mark never touches the right one.
  board.applyStructured('revise', { side: 'L', markId: 'DUP-1', x: '99', y: '0' });
  assert.equal(board.ticket('L', 'DUP-1').plan.xMilli, 99000);
  assert.equal(board.ticket('R', 'DUP-1').plan.xMilli, -8000);
  assert.equal(board.ticket('L', 'DUP-1').reviseCount, 1);
  assert.equal(board.ticket('R', 'DUP-1').reviseCount, 0);

  const both = board.listTickets({ actor: '同名演员' });
  assert.equal(both.length, 2);
  assert.deepEqual(both.map((t) => t.side).sort(), ['L', 'R']);
  assert.equal(board.listTickets({ actor: '同名演员', side: 'L' }).length, 1);
});

test('cancel ordering per route is preserved and cancels mark tickets', () => {
  const board = mixedBoard();
  const sigs = board.signaturesByRoute();
  const cancelL = sigs.L.filter((s) => s[0] === 'cancel').map((s) => s[1]);
  const cancelR = sigs.R.filter((s) => s[0] === 'cancel').map((s) => s[1]);
  assert.deepEqual(cancelL, fixture.expected.cancelOrder.L.map((k) => k.split(':')[1]));
  assert.deepEqual(cancelR, fixture.expected.cancelOrder.R.map((k) => k.split(':')[1]));
  for (const key of fixture.expected.cancelOrder.L) {
    const [side, id] = key.split(':');
    assert.equal(board.ticket(side, id).status, 'cancelled');
    assert.equal(board.ticket(side, id).cancelSeq !== null, true);
  }
});

test('snapshot at an event seq reconstructs the stage at that moment', () => {
  const board = new StageMarkBoard();
  board.ingestRecord('L|CUE T-1 甲 L #ff0000 1 1');
  board.ingestRecord('R|CUE T-2 乙 R #00ff00 2 2');
  board.ingestRecord('L|MEASURE T-1 1.05 1.02');
  board.ingestRecord('L|CANCEL T-1');

  const afterCueL = board.sceneAt(0);
  assert.equal(afterCueL.marks.length, 1);
  assert.equal(afterCueL.marks[0].key, 'L:T-1');
  assert.equal(afterCueL.marks[0].measured, null);

  const afterMeasure = board.sceneAt(2);
  assert.equal(afterMeasure.marks.length, 2);
  const m1 = afterMeasure.marks.find((m) => m.key === 'L:T-1');
  assert.ok(m1.measured);
  assert.equal(m1.measured.pass, true);
  assert.equal(m1.status, 'measured');

  const afterCancel = board.sceneAt(3);
  const m1c = afterCancel.marks.find((m) => m.key === 'L:T-1');
  assert.equal(m1c.status, 'cancelled');
  // The measurement row still exists in the historical projection.
  assert.equal(afterCancel.rows.length, 1);

  // Later prefixes never leak into an earlier snapshot.
  assert.equal(board.sceneAt(1).rows.length, 0);
  assert.equal(board.sceneAt(0).marks.find((m) => m.key === 'R:T-2'), undefined);
  assert.ok(board.sceneAt(1).marks.find((m) => m.key === 'R:T-2'));
});

test('scene hash is stable and identical for replica boards replaying events', () => {
  const origin = mixedBoard();
  const latest = origin.sceneAt();
  const h1 = sceneHash(latest);
  const h2 = origin.sceneHashAt();
  assert.equal(h1, h2);
  assert.match(h1, /^v1-[0-9a-f]{8}$/);

  // Four terminals each keep a replica fed with the same ordered events.
  const replicas = Array.from({ length: 4 }, () => new StageMarkBoard());
  for (const event of origin.events) {
    for (const replica of replicas) replica.applyEvent(event);
  }
  for (const replica of replicas) {
    assert.equal(replica.eventCount, origin.eventCount);
    assert.equal(replica.sceneHashAt(), h1);
  }

  // One more revise on the origin; replicas applying it converge to a new hash.
  const ev = origin.applyStructured('revise', { side: 'L', markId: 'L-001', x: '100', y: '0' });
  const newHash = origin.sceneHashAt(ev.seq);
  for (const replica of replicas) {
    replica.applyEvent(ev);
    assert.equal(replica.sceneHashAt(ev.seq), newHash);
  }
  assert.notEqual(newHash, h1);
});

test('whole-route loading and mixed cut loading converge to the same state', () => {
  const whole = new StageMarkBoard();
  loadFixtureWhole(whole, fixture);
  const mixed = mixedBoard();
  assert.equal(whole.eventCount, mixed.eventCount);
  assert.equal(whole.sceneHashAt(), mixed.sceneHashAt());
  // Arrival order differs (whole = L route then R route; mixed = interleaved),
  // so compare the per-key verdict tuples as an order-independent multiset.
  const rowTuple = (r) => [r.key, r.pass, r.deviationMc];
  assert.deepEqual(
    whole.rows().map(rowTuple).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    mixed.rows().map(rowTuple).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
  );
});

test('parse errors are isolated and reported without dropping valid records', () => {
  const board = new StageMarkBoard();
  const result = board.feed('L', 'L|CUE OK-1 甲 L #fff 1 2\n');
  const bad = board.feed('L', 'L|CUE BAD 演员 L #fff not-a-number 2\n');
  const good = board.feed('L', 'L|MEASURE OK-1 1.1 2\n');
  assert.equal(result.events.length, 1);
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0].message, /bad x coordinate/);
  assert.equal(good.events.length, 1);
  assert.equal(board.eventCount, 2);
  assert.equal(board.errors.length, 1);
  assert.equal(board.ticket('L', 'OK-1').measurement.pass, true);
});

test('listener receives every committed event in order and reset clears all state', () => {
  const board = new StageMarkBoard();
  const kinds = [];
  const unsubscribe = board.addListener((event) => kinds.push(event.kind));
  board.ingestRecord('L|CUE A 甲 L #fff 1 2');
  board.ingestRecord('L|MEASURE A 1 2');
  assert.deepEqual(kinds, ['cue', 'measure']);
  unsubscribe();
  board.ingestRecord('L|CANCEL A');
  assert.deepEqual(kinds, ['cue', 'measure']);

  board.reset();
  assert.equal(board.eventCount, 0);
  assert.equal(board.rows().length, 0);
  assert.equal(board.errors.length, 0);
  assert.equal(board.pendingByRoute.L, '');
  board.feed('L', 'L|CUE B 乙 L #000 3 4\n');
  assert.equal(board.ticket('L', 'B').actor, '乙');
});

test('projectScene clamps out-of-range display coordinates to the plan bounds', () => {
  const board = new StageMarkBoard();
  // 9000 cm east and 6000 cm south are far outside the 1600x1000 cm deck.
  board.ingestRecord('L|CUE FAR 甲 L #fff 9000 -6000');
  const scene = board.sceneAt();
  const mark = scene.marks[0];
  assert.equal(mark.plan.px, 100);
  assert.equal(mark.plan.py, 100);
  assert.equal(projectScene(board.events).geometry.widthCm, 1600);
});
