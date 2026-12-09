#!/usr/bin/env node
/**
 * Confirmation throughput benchmark.
 *
 * Measures steady-state cost of confirming one coordinate token:
 * tokenizer push (chunk already split) + exact parse + ledger append.
 * Each timed run uses a fresh bench so every run measures the same workload.
 * Run with `npm run bench`; the reported median is the figure to quote.
 */

import { performance } from 'node:perf_hooks';
import { WhiteboardBench } from '../src/board.js';

const TARGET = 10_000;
const RUNS = 7;
const TOKENS = 4000;

function buildChunks(chunkCount = 7) {
  const forms = ['2.5', '-0', '0', '1e-3', '-2.05', '.75', '1.2345', '2.05'];
  const tokens = Array.from({ length: TOKENS }, (_, i) => forms[i % forms.length]);
  // Every token is followed by a delimiter, so the chunk split needs no flush.
  const text = tokens.join(' ') + ' ';
  const size = Math.ceil(text.length / chunkCount);
  const chunks = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

function timedRun(chunks) {
  const bench = new WhiteboardBench();
  const started = performance.now();
  let seen = 0;
  for (const chunk of chunks) seen += bench.feed(chunk).confirmed.length;
  const elapsedMs = performance.now() - started;
  if (seen !== TOKENS || bench.count !== TOKENS) {
    throw new Error(`expected ${TOKENS} confirmations, saw ${seen}`);
  }
  return { elapsedMs, perSecond: TOKENS / (elapsedMs / 1000) };
}

const chunks = buildChunks();
const results = [];
for (let i = 0; i < RUNS; i += 1) results.push(timedRun(chunks));

results.sort((a, b) => a.perSecond - b.perSecond);
const median = results[Math.floor(results.length / 2)];
const best = results[results.length - 1];

const format = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 0 });

console.log(`confirmations: ${format(TOKENS)} tokens per run, ${RUNS} runs`);
console.log(`median: ${format(median.perSecond)} confirmations/s`);
console.log(`best:   ${format(best.perSecond)} confirmations/s`);
console.log(`median run: ${median.elapsedMs.toFixed(2)} ms`);
console.log(
  median.perSecond >= TARGET
    ? `PASS: at least ${format(TARGET)} per second`
    : `FAIL: below ${format(TARGET)} per second`,
);

if (median.perSecond < TARGET) process.exitCode = 1;
