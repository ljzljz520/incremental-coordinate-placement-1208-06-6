/**
 * Deterministic cut / interleaving helpers for the fragmentation
 * equivalence checks. Everything is pure so the same seed reproduces the same
 * cut plan in tests, the CLI and the browser demo.
 */

/** Mulberry32 seeded PRNG. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Split `text` into chunks whose boundaries are random character positions.
 * `minLen`/`maxLen` bound chunk size; cuts may land anywhere (inside signs,
 * decimals or names). The concatenation of chunks is exactly `text`.
 */
export function randomChunks(text, { seed = 1, minLen = 1, maxLen = 12, rng = null } = {}) {
  const rand = rng ?? mulberry32(seed);
  const chunks = [];
  let cursor = 0;
  while (cursor < text.length) {
    const span = minLen + Math.floor(rand() * Math.max(1, maxLen - minLen + 1));
    const end = Math.min(text.length, cursor + span);
    chunks.push(text.slice(cursor, end));
    cursor = end;
  }
  return chunks;
}

/** Split at every given cut position (positions are indices into the string). */
export function splitAtCuts(text, cuts) {
  const sorted = [...new Set(cuts.filter((c) => c > 0 && c < text.length))].sort((a, b) => a - b);
  const chunks = [];
  let cursor = 0;
  for (const cut of sorted) {
    chunks.push(text.slice(cursor, cut));
    cursor = cut;
  }
  chunks.push(text.slice(cursor));
  return chunks;
}

/** All single-cut splits of a string: `[prefix, suffix]` for every position. */
export function everySingleCut(text) {
  const cuts = [];
  for (let cut = 1; cut < text.length; cut += 1) {
    cuts.push([text.slice(0, cut), text.slice(cut)]);
  }
  return cuts;
}

/**
 * Interleave two ordered chunk lists while preserving each route's chunk
 * order. At each step the next route is chosen by the seeded RNG (or
 * alternately when `alternate` is set), so the resulting tagged feed mimics
 * two wing messages arriving mixed on one ingestion path.
 */
export function interleaveChunks(leftChunks, rightChunks, { seed = 1, alternate = false, rng = null } = {}) {
  const rand = rng ?? mulberry32(seed);
  const li = [];
  const ri = [];
  for (let i = 0; i < leftChunks.length; i += 1) li.push({ route: 'L', chunk: leftChunks[i] });
  for (let i = 0; i < rightChunks.length; i += 1) ri.push({ route: 'R', chunk: rightChunks[i] });

  const mixed = [];
  let turn = 0;
  while (li.length > 0 || ri.length > 0) {
    let takeLeft;
    if (li.length === 0) takeLeft = false;
    else if (ri.length === 0) takeLeft = true;
    else if (alternate) {
      takeLeft = turn % 2 === 0;
      turn += 1;
    } else {
      takeLeft = rand() < 0.5;
    }
    mixed.push(takeLeft ? li.shift() : ri.shift());
  }
  return mixed;
}

/**
 * Build a mixed tagged feed from two whole route strings using random cuts.
 * Returns the `{ route, chunk }` items ready for `StageMarkBoard#feedMixed`
 * or `RouteMux#feed`.
 */
export function buildMixedFeed(leftText, rightText, options = {}) {
  const seed = options.seed ?? 1;
  const rng = mulberry32(seed);
  const leftChunks = randomChunks(leftText, { ...options, seed: undefined, rng });
  const rightChunks = randomChunks(rightText, { ...options, seed: undefined, rng });
  return interleaveChunks(leftChunks, rightChunks, { rng });
}
