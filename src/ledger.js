/**
 * Ordered log of confirmed landing points.
 *
 * Entries are immutable snapshots keyed by a sequence number. Replay reads the
 * same flat array that commit appends to, so the order and values of a sliced
 * replay are identical to the full commit.
 */

import { formatCoordinate, parseCoordinate } from './coord.js';

export class PositionLedger {
  #entries = [];

  get count() {
    return this.#entries.length;
  }

  get entries() {
    return this.#entries.slice();
  }

  get last() {
    return this.#entries.length === 0
      ? null
      : this.#entries[this.#entries.length - 1];
  }

  /**
   * Parse a raw coordinate token and append it. Returns the entry. Invalid
   * tokens throw and leave the ledger untouched.
   */
  commit(raw, meta = undefined) {
    const milli = parseCoordinate(raw);
    const seq = this.#entries.length;
    const entry = Object.freeze({
      seq,
      milli,
      cells: milli / 1000,
      text: formatCoordinate(milli),
      raw,
      meta,
    });
    this.#entries.push(entry);
    return entry;
  }

  at(index) {
    const entry = this.#entries[index];
    if (entry === undefined) {
      throw new RangeError(`no confirmed position at index ${index}`);
    }
    return entry;
  }

  /** Inclusive `from`, exclusive `to`, like Array#slice. */
  slice(from = 0, to = this.#entries.length) {
    const start = normalizeIndex(from, this.#entries.length);
    const end = normalizeIndex(to, this.#entries.length);
    if (start > end) return [];
    return this.#entries.slice(start, end);
  }

  replay(from = 0, to = this.#entries.length) {
    return this.slice(from, to);
  }

  clear() {
    this.#entries.length = 0;
  }

  toJSON() {
    return this.#entries.map((entry) => ({
      seq: entry.seq,
      milli: entry.milli,
      cells: entry.cells,
      text: entry.text,
      raw: entry.raw,
    }));
  }
}

function normalizeIndex(index, length) {
  if (!Number.isInteger(index)) {
    throw new TypeError(`index must be an integer, got ${index}`);
  }
  if (index < 0) return Math.max(length + index, 0);
  return Math.min(index, length);
}
