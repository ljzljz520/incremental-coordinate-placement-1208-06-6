/**
 * Independent placement verification.
 *
 * Planned and measured coordinates are milli-centimetre integers (see
 * protocol.js). The acceptance line is a radial error of at most 1 cm
 * (1000 mc). The pass decision uses exact squared integer arithmetic so a
 * value sitting exactly on the boundary is accepted ("卡在 1 厘米以内" is
 * inclusive) and float rounding can never flip a result.
 */

import { formatCoordinate, parseCoordinate } from '../coord.js';
import { MILLI_PER_CM, PASS_LIMIT_MC, markKey } from './protocol.js';

/**
 * Compute the deviation between a planned and a measured point.
 * Returns exact axis deltas, the squared radial distance, the rounded
 * milli-centimetre radius, canonical cm text and the pass flag.
 */
export function deviationBetween(plan, measured, limitMc = PASS_LIMIT_MC) {
  const planX = toMc(plan?.xMilli ?? plan?.x);
  const planY = toMc(plan?.yMilli ?? plan?.y);
  const measuredX = toMc(measured?.xMilli ?? measured?.x);
  const measuredY = toMc(measured?.yMilli ?? measured?.y);

  const dxMc = measuredX - planX;
  const dyMc = measuredY - planY;
  const devSq = dxMc * dxMc + dyMc * dyMc;
  const radiusMc = Math.sqrt(devSq);
  const deviationMc = Math.round(radiusMc);
  const limitSq = limitMc * limitMc;

  return {
    dxMc,
    dyMc,
    devSq,
    deviationMc,
    deviationText: formatCoordinate(deviationMc),
    limitMc,
    pass: devSq <= limitSq,
  };
}

function toMc(value) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`coordinate milli value must be a safe integer, got ${value}`);
    }
    return value;
  }
  // Strings are centimetre decimals; parse through the exact grid parser.
  return parseCoordinate(String(value));
}

/** Build one verification row for a returned slip against its plan. */
export function verifySlip({ side, markId, actor = null, color = null, plan, measured, seq = null, route = null, limitMc = PASS_LIMIT_MC }) {
  const deviation = deviationBetween(plan, measured, limitMc);
  return Object.freeze({
    seq,
    route,
    side: String(side).toUpperCase(),
    markId: String(markId),
    key: markKey(side, markId),
    actor,
    color,
    planXMilli: toMc(plan?.xMilli ?? plan?.x),
    planYMilli: toMc(plan?.yMilli ?? plan?.y),
    measuredXMilli: toMc(measured?.xMilli ?? measured?.x),
    measuredYMilli: toMc(measured?.yMilli ?? measured?.y),
    ...deviation,
    status: 'verified',
  });
}

/**
 * Verify a batch of returned slips whose arrival order is arbitrary.
 * `plans` is a Map keyed by `side:markId` (or an iterable of ticket states).
 * Rows are emitted in the exact order of `returns`, so shuffling the input
 * never changes any row's verdict or the aggregate counts.
 */
export function verifyBatch(plans, returns, { limitMc = PASS_LIMIT_MC } = {}) {
  const planMap = plans instanceof Map ? plans : indexPlans(plans);
  const rows = [];
  const missing = [];

  for (let i = 0; i < returns.length; i += 1) {
    const slip = returns[i];
    const key = slip.key ?? markKey(slip.side ?? slip.route, slip.markId);
    const plan = planMap.get(key);
    if (!plan) {
      missing.push({ index: i, key, markId: slip.markId, side: slip.side });
      continue;
    }
    // Plan maps may hold bare points `{xMilli,yMilli}` or full ticket states.
    const planPoint = plan.plan ?? plan;
    rows.push(
      verifySlip({
        side: slip.side ?? plan.side,
        markId: slip.markId,
        actor: slip.actor ?? plan.actor ?? null,
        color: slip.color ?? plan.color ?? null,
        plan: planPoint,
        measured: slip,
        seq: slip.seq ?? i,
        route: slip.route ?? slip.side ?? null,
        ...(limitMc !== PASS_LIMIT_MC ? { limitMc } : {}),
      }),
    );
  }

  const summary = summarizeRows(rows, { totalReturns: returns.length, missing });
  return { rows, missing, summary };
}

export function indexPlans(tickets) {
  const map = new Map();
  for (const ticket of tickets) {
    map.set(ticket.key ?? markKey(ticket.side, ticket.markId), ticket);
  }
  return map;
}

export function summarizeRows(rows, { totalReturns = rows.length, missing = [] } = {}) {
  let passed = 0;
  let failed = 0;
  const bySide = {
    L: { total: 0, passed: 0, failed: 0 },
    R: { total: 0, passed: 0, failed: 0 },
  };
  for (const row of rows) {
    const bucket = bySide[row.side] ?? (bySide[row.side] = { total: 0, passed: 0, failed: 0 });
    bucket.total += 1;
    if (row.pass) {
      passed += 1;
      bucket.passed += 1;
    } else {
      failed += 1;
      bucket.failed += 1;
    }
  }
  return {
    slips: totalReturns,
    verified: rows.length,
    passed,
    failed,
    missing: missing.length,
    passLimitCm: PASS_LIMIT_MC / MILLI_PER_CM,
    bySide,
    complete: passed === rows.length && missing.length === 0 && rows.length > 0,
  };
}
