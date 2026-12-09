#!/usr/bin/env node
/**
 * Stage acceptance verifier (CLI).
 *
 * Runs the exact fault-tolerance acceptance from the task:
 *   1. arbitrary cuts inside minus signs / decimals / actor names and a mixed
 *      two-route feed; compared per route against whole-string processing;
 *   2. the 600 shuffled returned slips judged at the 1 cm radial threshold;
 *   3. left/right same-name actors kept independently scoped;
 *   4. cancel ordering per wing matches the route strings.
 *
 * Exit code 0 only when every check agrees with the deterministic manifest.
 *
 * Usage: node scripts/stage-verify.js [--json=report.json] [--seeds=12]
 */

import { writeFileSync } from 'node:fs';

import {
  StageMarkBoard,
  buildStageFixture,
  buildMixedFeed,
  equivalenceReport,
  verifyBatch,
  indexPlans,
} from '../src/stage/index.js';

const args = new Set(process.argv.slice(2));
const jsonArg = process.argv.find((a) => a.startsWith('--json='));
const seedsArg = process.argv.find((a) => a.startsWith('--seeds='));
const seedCount = seedsArg ? Number(seedsArg.split('=')[1]) : 12;

const fixture = buildStageFixture();
const { left, right } = fixture.routes;

const lines = [];
const log = (text = '') => lines.push(text);
const hr = (title) => log(`\n== ${title} ${"=".repeat(Math.max(0, 62 - title.length))}`);

log('舞台贴位单 · 验收复核');
log(`夹具：${fixture.name}（seed=${fixture.seed}）`);
log(`阈值：实贴径向偏差 ≤ ${fixture.passLimitCm} cm 判定过关`);

// ---- 1. fragmentation + two-route mixing equivalence -----------------------
const seeds = Array.from({ length: seedCount }, (_, i) => 1000 + i * 7919);
const report = equivalenceReport(left, right, { seeds, minLen: 1, maxLen: 16 });

hr('解析容错：任意切点 × 双路混送 vs 逐路整串');
for (const trial of report.trials) {
  log(
    `  seed=${String(trial.seed).padStart(6)}  chunks=${String(trial.chunkCount).padStart(5)}  ` +
      `records=${String(trial.recordCount).padStart(4)}  errors=${trial.errorCount}  ` +
      `${trial.ok ? 'PASS' : 'FAIL'}`,
  );
  if (!trial.ok) {
    for (const diff of trial.differences.slice(0, 3)) log(`    ✗ ${JSON.stringify(diff)}`);
  }
}
log(`  等价性总判：${report.ok ? 'PASS（编号/坐标/撤单顺序逐路丝毫不差）' : 'FAIL'}`);

// ---- 2. one full mixed run feeding the 600 slips ---------------------------
const mixed = new StageMarkBoard();
const feed = buildMixedFeed(left, right, { seed: 20261209, minLen: 1, maxLen: 10 });
const fed = mixed.feedMixed(feed);
mixed.flush();
const rows = mixed.rows();

hr('600 份乱序走位签复核（混流切块后解出）');
log(`  解出记录事件：${mixed.eventCount}（喂入 chunk ${feed.length}，解析错误 ${mixed.errors.length}）`);
log(`  实测回传行：${rows.length}（期望 ${fixture.expected.total}）`);

let mismatch = 0;
for (const row of rows) {
  const expected = fixture.expected.slips[row.key];
  if (!expected) {
    mismatch += 1;
    continue;
  }
  if (expected.pass !== row.pass || expected.deviationMc !== row.deviationMc) {
    mismatch += 1;
    if (mismatch <= 5) {
      log(`  ✗ ${row.key} expected ${expected.deviationText}cm pass=${expected.pass}, got ${row.deviationText}cm pass=${row.pass}`);
    }
  }
}

const summary = mixed.summary();
log(`  过关（≤1cm）：${summary.passed}`);
log(`  超差（>1cm）：${summary.failed}`);
log(`  已撤单标记：${summary.cancelled}`);
log(`  左台 L：过关 ${summary.bySide.L.passed}/${summary.bySide.L.total}，超差 ${summary.bySide.L.failed}`);
log(`  右台 R：过关 ${summary.bySide.R.passed}/${summary.bySide.R.total}，超差 ${summary.bySide.R.failed}`);
log(`  与夹具清单逐项比对：${mismatch === 0 ? 'PASS（600 项全部一致）' : `FAIL（${mismatch} 项不一致）`}`);

// ---- 3. order-independent batch verification over the shuffled returns -----
const plans = indexPlans(mixed.listTickets());
const batch = verifyBatch(plans, fixture.returns);
const batchMismatch =
  batch.summary.passed !== fixture.expected.passed ||
  batch.summary.failed !== fixture.expected.failed ||
  batch.rows.length !== 600 ||
  batch.missing.length !== 0;
hr('乱序回传独立批次（verifyBatch，输入顺序与编号无关）');
log(`  returns=${fixture.returns.length} rows=${batch.rows.length} missing=${batch.missing.length}`);
log(`  passed=${batch.summary.passed} failed=${batch.summary.failed}（清单 ${fixture.expected.passed}/${fixture.expected.failed}）`);
log(`  乱序无关性：${batchMismatch ? 'FAIL' : 'PASS'}`);

// ---- 4. same-name actors on L/R stay independently scoped ------------------
hr('重名演员左右侧台独立查证');
const duplicateNames = fixture.sharedActors;
let scopeOk = true;
for (const actor of duplicateNames) {
  const l = mixed.listTickets({ actor, side: 'L' });
  const r = mixed.listTickets({ actor, side: 'R' });
  const lKeys = new Set(l.map((t) => t.key));
  const rKeys = new Set(r.map((t) => t.key));
  const disjoint = [...lKeys].every((key) => !rKeys.has(key));
  const scoped =
    l.every((t) => t.side === 'L' && t.key.startsWith('L:')) &&
    r.every((t) => t.side === 'R' && t.key.startsWith('R:'));
  const lColors = [...new Set(l.map((t) => t.color))].join('/');
  const rColors = [...new Set(r.map((t) => t.color))].join('/');
  log(
    `  ${actor}：L ${l.length} 点 色[${lColors}] · R ${r.length} 点 色[${rColors}] · ` +
      `${disjoint && scoped ? '作用域独立' : '作用域串扰!'}`,
  );
  if (!disjoint || !scoped || l.length === 0 || r.length === 0) scopeOk = false;
}

// Worst case: identical actor name AND identical bare mark id on both wings.
const dupProbe = new StageMarkBoard();
dupProbe.ingestRecord('L|CUE DUP-1 同名演员 左 #D7263D 12.5 -3.2');
dupProbe.ingestRecord('R|CUE DUP-1 同名演员 右 #2A4D8F -8.0 4.5');
const dupL = dupProbe.ticket('L', 'DUP-1');
const dupR = dupProbe.ticket('R', 'DUP-1');
const dupIndependent =
  dupL && dupR &&
  dupL.key === 'L:DUP-1' && dupR.key === 'R:DUP-1' &&
  dupL.color === '#d7263d' && dupR.color === '#2a4d8f' &&
  dupL.plan.xMilli === 12500 && dupR.plan.xMilli === -8000 &&
  dupL.plan.yMilli === -3200 && dupR.plan.yMilli === 4500;
log(`  同名+同编号最坏探针：${dupIndependent ? 'PASS（L/R 贴位与标色各自独立查证）' : 'FAIL'}`);
if (!dupIndependent) scopeOk = false;
log(`  重名隔离总判：${scopeOk ? 'PASS' : 'FAIL'}`);

// ---- 5. cancel ordering per wing ------------------------------------------
hr('撤单先后顺序');
const sigs = mixed.signaturesByRoute();
for (const route of ['L', 'R']) {
  const cancels = sigs[route].filter((s) => s[0] === 'cancel').map((s) => s[2] ? `${route}:${s[1]}` : s[1]);
  const expectedOrder = fixture.expected.cancelOrder[route === 'L' ? 'L' : 'R'];
  const ok = JSON.stringify(cancels) === JSON.stringify(expectedOrder);
  log(`  ${route} 撤单序列：${cancels.join(' → ')}`);
  log(`  顺序核对：${ok ? 'PASS' : `FAIL expected ${JSON.stringify(expectedOrder)}`}`);
  if (!ok) scopeOk = false;
}

// ---- verdict --------------------------------------------------------------
const allOk =
  report.ok &&
  mixed.errors.length === 0 &&
  rows.length === 600 &&
  mismatch === 0 &&
  !batchMismatch &&
  scopeOk &&
  summary.passed === fixture.expected.passed;

hr('验收结论');
log(allOk ? '  ✅ 全部通过：容错等价、600 签偏差判定、重名隔离、撤单顺序均一致。' : '  ❌ 存在不一致项，见上方 FAIL。');

const output = lines.join('\n');
console.log(output);

if (jsonArg) {
  const path = jsonArg.split('=')[1];
  writeFileSync(path, `${JSON.stringify({
    ok: allOk,
    equivalence: { ok: report.ok, trialCount: report.trialCount },
    slips: {
      total: rows.length,
      passed: summary.passed,
      failed: summary.failed,
      cancelled: summary.cancelled,
      manifestPassed: fixture.expected.passed,
      manifestFailed: fixture.expected.failed,
      perSlipMismatches: mismatch,
    },
    duplicateScopeOk: scopeOk,
  }, null, 2)}\n`);
  console.log(`\n报告 JSON 已写入 ${path}`);
}

process.exit(allOk ? 0 : 1);
