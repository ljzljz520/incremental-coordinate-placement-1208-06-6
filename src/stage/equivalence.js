/**
 * Fragmentation / two-route mixing equivalence.
 *
 * The acceptance rule: cut minus signs, decimals and actor names at arbitrary
 * positions, interleave chunks of the two wing routes, and feed them through
 * one board. The decoded ids, coordinates and per-route cancel ordering must be
 * exactly the same as processing each route's complete string on its own.
 *
 * This module is the single reference implementation used by the Node tests,
 * `scripts/stage-verify.js` and the browser fault-tolerance panel.
 */

import { StageMarkBoard } from './markboard.js';
import { buildMixedFeed } from './cut.js';

/** Process one route's complete string as a single whole submission. */
export function processRouteWhole(route, text) {
  const board = new StageMarkBoard();
  const result = board.loadRoute(route, text);
  if (result.errors.length > 0) {
    throw new Error(`whole-route ${route} produced parse errors: ${JSON.stringify(result.errors[0])}`);
  }
  return board;
}

/**
 * Run one seeded cut-and-mix trial into a fresh board and compare its
 * per-route signatures against the whole-string reference boards.
 */
export function runMixedTrial(leftText, rightText, { seed = 1, minLen = 1, maxLen = 12 } = {}) {
  const refL = processRouteWhole('L', leftText);
  const refR = processRouteWhole('R', rightText);
  const reference = { L: refL.signaturesByRoute().L, R: refR.signaturesByRoute().R };

  const mixedBoard = new StageMarkBoard();
  const feed = buildMixedFeed(leftText, rightText, { seed, minLen, maxLen });
  const fed = mixedBoard.feedMixed(feed);
  const flushed = mixedBoard.flush();
  const errors = [...fed.errors, ...flushed.errors];

  const actual = mixedBoard.signaturesByRoute();
  const differences = [];
  for (const route of ['L', 'R']) {
    const expected = reference[route];
    const got = actual[route];
    if (got.length !== expected.length) {
      differences.push({ route, reason: 'length', expected: expected.length, actual: got.length });
      continue;
    }
    for (let i = 0; i < expected.length; i += 1) {
      if (JSON.stringify(expected[i]) !== JSON.stringify(got[i])) {
        differences.push({ route, index: i, expected: expected[i], actual: got[i] });
        break;
      }
    }
  }

  return {
    seed,
    chunkCount: feed.length,
    recordCount: fed.records + flushed.records,
    eventCount: mixedBoard.eventCount,
    errors,
    ok: differences.length === 0 && errors.length === 0,
    differences,
    reference,
    actual,
    board: mixedBoard,
  };
}

/** Run many seeded trials and aggregate the verdict. */
export function equivalenceReport(leftText, rightText, { seeds = [1, 2, 3, 42, 20261209], minLen = 1, maxLen = 12 } = {}) {
  const trials = seeds.map((seed) => runMixedTrial(leftText, rightText, { seed, minLen, maxLen }));
  const firstFailure = trials.find((t) => !t.ok) ?? null;
  return {
    ok: trials.every((t) => t.ok),
    trialCount: trials.length,
    seeds,
    trials: trials.map((t) => ({
      seed: t.seed,
      chunkCount: t.chunkCount,
      recordCount: t.recordCount,
      eventCount: t.eventCount,
      errorCount: t.errors.length,
      ok: t.ok,
      differences: t.differences,
    })),
    firstFailure,
    reference: trials[0] ? trials[0].reference : null,
  };
}

/**
 * Exhaustive single-cut equivalence for a small pair of route strings: every
 * cut position of each route is combined with a deterministic interleaving.
 */
export function exhaustiveCutEquivalence(leftText, rightText) {
  const refL = processRouteWhole('L', leftText);
  const refR = processRouteWhole('R', rightText);
  const reference = { L: refL.signaturesByRoute().L, R: refR.signaturesByRoute().R };

  const failures = [];
  let trials = 0;
  for (let cutL = 0; cutL <= leftText.length; cutL += 1) {
    for (let cutR = 0; cutR <= rightText.length; cutR += 1) {
      const leftChunks = cutL === 0 ? [leftText] : [leftText.slice(0, cutL), leftText.slice(cutL)];
      const rightChunks = cutR === 0 ? [rightText] : [rightText.slice(0, cutR), rightText.slice(cutR)];
      const items = [];
      const max = Math.max(leftChunks.length, rightChunks.length);
      for (let i = 0; i < max; i += 1) {
        if (leftChunks[i] !== undefined) items.push({ route: 'L', chunk: leftChunks[i] });
        if (rightChunks[i] !== undefined) items.push({ route: 'R', chunk: rightChunks[i] });
      }
      const board = new StageMarkBoard();
      board.feedMixed(items);
      board.flush();
      trials += 1;
      const actual = board.signaturesByRoute();
      if (JSON.stringify(actual.L) !== JSON.stringify(reference.L) ||
          JSON.stringify(actual.R) !== JSON.stringify(reference.R)) {
        failures.push({ cutL, cutR });
        if (failures.length >= 5) return { ok: false, trials, failures };
      }
    }
  }
  return { ok: failures.length === 0, trials, failures };
}
