/**
 * Deterministic builder for the 600-slip theatre fixture.
 *
 * The same builder runs in Node (scripts/generate-stage-fixture.js writes the
 * JSON/text artefacts) and in the browser demo, so the acceptance window and
 * the automated verifier always see identical data. It emits two wing route
 * strings (CUE / REVISE / CANCEL / shuffled MEASURE records), a globally
 * shuffled `returns` batch, and the exact expected verdicts computed through
 * the same integer deviation math the board uses.
 */

import { formatCoordinate } from '../coord.js';
import { mulberry32 } from './cut.js';
import {
  LABEL_PALETTE,
  encodeRecord,
  hashString,
} from './protocol.js';
import { deviationBetween } from './verify.js';

export const FIXTURE_SEED = 20261209;
export const SLIP_COUNT = 600;
export const PER_SIDE = 300;
export const CANCEL_EXTRA_PER_SIDE = 6;
export const REVISE_EVERY = 25;
export const PASS_RATIO_TARGET = 0.72;

export const SHARED_ACTORS = ['林夏', '王芳', '陈默', '赵一鸣', '周岚', '吴桐'];
const LEFT_SIDE_ACTORS = ['苏晚', '何舟', '高翔', '罗静', '梁辰', '谢云', '唐宁', '韩雪', '冯远', '董洁', '程实', '曹颖'];
const RIGHT_SIDE_ACTORS = ['沈括', '韩梅', '许巍', '邓琳', '彭飞', '曾黎', '萧然', '田甜', '潘越', '袁泉', '蒋欣', '蔡明'];

const pad3 = (n) => String(n).padStart(3, '0');

function shuffled(array, rng) {
  const out = array.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Build the full fixture object. `options.seed` overrides the fixed seed.
 */
export function buildStageFixture(options = {}) {
  const seed = options.seed ?? FIXTURE_SEED;
  const rng = mulberry32(seed);

  // Same-name actors get independently assigned colours per wing; for the six
  // shared names the two wings are forced to differ, proving the scoping.
  const sharedColorIndex = new Map();
  for (const actor of SHARED_ACTORS) {
    const leftIdx = hashString(`L:${actor}`) % LABEL_PALETTE.length;
    const offset = 1 + (hashString(`R:${actor}:${seed}`) % (LABEL_PALETTE.length - 1));
    const rightIdx = (leftIdx + offset) % LABEL_PALETTE.length;
    sharedColorIndex.set(actor, { L: leftIdx, R: rightIdx });
  }

  const colorFor = (side, actor) => {
    if (SHARED_ACTORS.includes(actor)) return LABEL_PALETTE[sharedColorIndex.get(actor)[side]].hex;
    return LABEL_PALETTE[hashString(`${side}:${actor}`) % LABEL_PALETTE.length].hex;
  };

  const routes = { L: [], R: [] };
  const routeTexts = { left: '', right: '' };
  const allReturns = [];
  const expectedSlips = {};
  const bySide = {
    L: { total: 0, passed: 0, failed: 0 },
    R: { total: 0, passed: 0, failed: 0 },
  };
  const cancelOrder = { L: [], R: [] };
  const reviseKeys = { L: [], R: [] };

  for (const side of ['L', 'R']) {
    const roster = [...SHARED_ACTORS, ...(side === 'L' ? LEFT_SIDE_ACTORS : RIGHT_SIDE_ACTORS)];
    const marks = [];

    // 300 active marks per wing with planned positions on the stage.
    for (let i = 1; i <= PER_SIDE; i += 1) {
      const markId = `${side}-${pad3(i)}`;
      const actor = roster[(i * 13 + (side === 'R' ? 7 : 0)) % roster.length];
      const color = colorFor(side, actor);
      const xMilli = Math.floor((rng() * 2 - 1) * 720_000);
      const yMilli = Math.floor((rng() * 2 - 1) * 420_000);
      marks.push({ markId, side, actor, color, xMilli, yMilli, currentX: xMilli, currentY: yMilli, currentColor: color });

      routes[side].push(encodeRecord({
        kind: 'cue', route: side, side, markId, actor, color, xMilli, yMilli,
      }));
    }

    // Deterministic 改签 batch before the measured returns.
    for (const mark of marks) {
      const index = Number(mark.markId.split('-')[1]);
      if (index % REVISE_EVERY !== 0) continue;
      const nx = Math.max(-760_000, Math.min(760_000, mark.currentX + Math.floor((rng() * 2 - 1) * 60_000)));
      const ny = Math.max(-460_000, Math.min(460_000, mark.currentY + Math.floor((rng() * 2 - 1) * 40_000)));
      const changeColor = rng() < 0.5;
      let revisedColor = null;
      if (changeColor) {
        const others = LABEL_PALETTE.filter((c) => c.hex !== mark.currentColor);
        revisedColor = others[Math.floor(rng() * others.length)].hex;
        mark.currentColor = revisedColor;
      }
      mark.currentX = nx;
      mark.currentY = ny;
      reviseKeys[side].push(mark.markId);
      routes[side].push(encodeRecord({
        kind: 'revise', route: side, side, markId: mark.markId,
        xMilli: nx, yMilli: ny, color: revisedColor,
      }));
    }

    // Six extra marks that are cancelled before any measurement.
    for (let k = 1; k <= CANCEL_EXTRA_PER_SIDE; k += 1) {
      const markId = `${side}-9${pad3(k)}`;
      const actor = roster[(k * 5 + 3) % roster.length];
      const color = colorFor(side, actor);
      const xMilli = Math.floor((rng() * 2 - 1) * 700_000);
      const yMilli = Math.floor((rng() * 2 - 1) * 400_000);
      routes[side].push(encodeRecord({
        kind: 'cue', route: side, side, markId, actor, color, xMilli, yMilli,
      }));
      routes[side].push(encodeRecord({ kind: 'cancel', route: side, side, markId }));
      cancelOrder[side].push(`${side}:${markId}`);
    }

    // 300 measured returns in shuffled order; noise class decides the verdict.
    const shuffledMarks = shuffled(marks, rng);
    for (const mark of shuffledMarks) {
      const passClass = rng() < PASS_RATIO_TARGET;
      let radiusMc;
      if (passClass) {
        radiusMc = rng() < 0.18 ? 985 + Math.floor(rng() * 15) : 10 + Math.floor(rng() * 880);
      } else {
        radiusMc = 1150 + Math.floor(rng() * 4800);
      }
      const angle = rng() * Math.PI * 2;
      let dx = Math.round(radiusMc * Math.cos(angle));
      let dy = Math.round(radiusMc * Math.sin(angle));
      // For the within-tolerance class, rounding must not push the vector past
      // the exact 1000 mc boundary; scale only those samples.
      if (passClass && dx * dx + dy * dy > 1_000_000) {
        const scale = 999 / Math.sqrt(dx * dx + dy * dy);
        dx = Math.round(dx * scale);
        dy = Math.round(dy * scale);
      }
      const measuredX = mark.currentX + dx;
      const measuredY = mark.currentY + dy;

      const deviation = deviationBetween(
        { xMilli: mark.currentX, yMilli: mark.currentY },
        { xMilli: measuredX, yMilli: measuredY },
      );
      const key = `${side}:${mark.markId}`;
      expectedSlips[key] = {
        side,
        markId: mark.markId,
        actor: mark.actor,
        color: mark.currentColor,
        pass: deviation.pass,
        deviationMc: deviation.deviationMc,
        deviationText: deviation.deviationText,
      };
      bySide[side].total += 1;
      if (deviation.pass) bySide[side].passed += 1;
      else bySide[side].failed += 1;

      const record = {
        route: side, side, markId: mark.markId,
        x: formatCoordinate(measuredX),
        y: formatCoordinate(measuredY),
        xMilli: measuredX,
        yMilli: measuredY,
      };
      allReturns.push(record);
      routes[side].push(encodeRecord({
        kind: 'measure', route: side, side, markId: mark.markId,
        xMilli: measuredX, yMilli: measuredY,
      }));
    }

    routeTexts[side === 'L' ? 'left' : 'right'] = `${routes[side].join('\n')}\n`;
  }

  // The 600 returns are handed back globally out of order.
  const returns = shuffled(allReturns, mulberry32(seed ^ 0x9e3779b9));

  const passed = bySide.L.passed + bySide.R.passed;
  const failed = bySide.L.failed + bySide.R.failed;

  return {
    name: 'stage-slips-600',
    seed,
    generatedFor: '舞台贴位单 · 600 份乱序走位签验收',
    units: 'cm',
    coordinateGrid: 'milli-centimetre integer (1 cm = 1000 mc)',
    passLimitCm: 1,
    counts: {
      slips: SLIP_COUNT,
      left: PER_SIDE,
      right: PER_SIDE,
      cancelExtraPerSide: CANCEL_EXTRA_PER_SIDE,
      cancels: CANCEL_EXTRA_PER_SIDE * 2,
      revises: reviseKeys.L.length + reviseKeys.R.length,
      sharedActors: SHARED_ACTORS.length,
      palette: LABEL_PALETTE.length,
    },
    sharedActors: SHARED_ACTORS,
    palette: LABEL_PALETTE,
    routes: routeTexts,
    returns,
    expected: {
      total: SLIP_COUNT,
      passed,
      failed,
      bySide,
      cancelOrder,
      reviseKeys,
      slips: expectedSlips,
    },
  };
}

/** Load both whole route strings into a board in fixed channel order. */
export function loadFixtureWhole(board, fixture = buildStageFixture()) {
  const left = board.loadRoute('left', fixture.routes.left);
  const right = board.loadRoute('right', fixture.routes.right);
  return {
    records: left.records + right.records,
    events: [...left.events, ...right.events],
    errors: [...left.errors, ...right.errors],
  };
}
