#!/usr/bin/env node
/**
 * Generate a deterministic 4000-segment recording fixture.
 *
 * The recording is split into chunks whose boundaries all fall inside a
 * coordinate token (never on a delimiter), including one directly after a
 * decimal point, so replaying it exercises the partial-token path. A few
 * positions are also written beyond the 3-decimal grid to exercise rounding.
 */

import { writeFileSync } from 'node:fs';

const SEGMENTS = 4000;
const DELIMITER = ' ';
const CHUNK_COUNT = 7;

const forms = [
  (i) => `${(i * 0.25) % 40}`,
  (i) => `-${((i * 0.25) % 40) + 0.5}`,
  (i) => `${((i * 7) % 60) / 8}`,
  (i) => `-0`,
  (i) => `0`,
  (i) => `1e${(i % 4) - 1}`,
  (i) => `-2.5e-1`,
  (i) => `2.05`,
  (i) => `.${(i % 9) + 1}`,
  (i) => `${(i % 5) + 1}.${(i % 10)}${(i % 7)}`,
  (i) => `1.2345`,
];

const tokens = Array.from({ length: SEGMENTS }, (_, i) =>
  forms[i % forms.length](i),
);
const recording = tokens.join(DELIMITER) + '\n';

function isDelimiter(ch) {
  return ch === ' ' || ch === '\n' || ch === '\t' || ch === ',' || ch === ';';
}

// Candidate cut points that split a token rather than a delimiter run.
const candidates = [];
for (let i = 1; i < recording.length; i += 1) {
  if (!isDelimiter(recording[i - 1]) && !isDelimiter(recording[i])) {
    candidates.push(i);
  }
}

// Prefer a cut immediately after a decimal point for the first boundary.
const dotCuts = candidates.filter((i) => recording[i - 1] === '.');
const picks = [];
const stride = Math.floor(candidates.length / (CHUNK_COUNT - 1));
for (let k = 1; k < CHUNK_COUNT; k += 1) {
  const base = candidates[Math.min(k * stride, candidates.length - 1)];
  picks.push(base);
}
if (dotCuts.length > 0) picks[0] = dotCuts[0];
picks.sort((a, b) => a - b);

const chunks = [];
let cursor = 0;
for (const cut of picks) {
  chunks.push(recording.slice(cursor, cut));
  cursor = cut;
}
chunks.push(recording.slice(cursor));

const fixture = {
  name: 'four-thousand-segments',
  segmentCount: SEGMENTS,
  grid: 0.001,
  delimiter: DELIMITER,
  chunks,
  recording,
};

writeFileSync(
  new URL('../fixtures/recording-4000.json', import.meta.url),
  JSON.stringify(fixture, null, 2) + '\n',
);
writeFileSync(
  new URL('../fixtures/recording-4000.txt', import.meta.url),
  recording,
);

const firstChars = chunks.map((c) => JSON.stringify(c.slice(0, 3)).slice(1, -1));
console.log(
  `wrote ${SEGMENTS} segments in ${chunks.length} chunks ` +
    `(${recording.length} bytes); chunk starts: ${firstChars.join(' | ')}`,
);
