/**
 * Whiteboard positioning bench.
 *
 * Combines the streaming tokenizer with the confirmed-position ledger and adds
 * the interactive pieces: placing markers, rehearsing a move without touching
 * history, and stepping back through confirmed landings.
 */

import { CoordinateStream } from './stream.js';
import { PositionLedger } from './ledger.js';
import {
  formatCoordinate,
  isZero,
  parseCoordinate,
} from './coord.js';

/** Largest absolute coordinate the bench accepts, in milli-cells (50 cells). */
export const MAX_POSITION_MILLI = 50_000;

export class WhiteboardBench {
  #stream;
  #ledger;
  #marker = 0;
  #draft = null;
  #errors = [];

  constructor({ listeners = {} } = {}) {
    this.#stream = new CoordinateStream();
    this.#ledger = new PositionLedger();
    this.listeners = listeners;
  }

  get pendingText() {
    return this.#stream.pending;
  }

  get marker() {
    return this.#marker;
  }

  get markerText() {
    return formatCoordinate(this.#marker);
  }

  get draft() {
    return this.#draft;
  }

  get errors() {
    return this.#errors.slice();
  }

  get count() {
    return this.#ledger.count;
  }

  get lastConfirmed() {
    return this.#ledger.last;
  }

  /**
   * Feed a text chunk. Validated tokens are committed, malformed tokens are
   * skipped and reported in `errors` so one bad number cannot drop the rest of
   * the chunk.
   */
  feed(chunk) {
    const rawTokens = this.#stream.push(chunk);
    return this.#commitAll(rawTokens);
  }

  /** Confirm whatever is pending, for example when the user presses Enter. */
  flush() {
    return this.#commitAll(this.#stream.flushPending());
  }

  /** Close the stream. An unterminated tail stays unconfirmed. */
  end() {
    return this.#stream.end();
  }

  get ended() {
    return this.#stream.closed;
  }

  /** Place a marker: commit an absolute coordinate to history. */
  place(raw, meta = undefined) {
    const result = this.#commitAll([raw], meta);
    if (result.errors.length > 0) {
      throw result.errors[0].error;
    }
    return result.confirmed[0];
  }

  /**
   * Rehearse a move. With `relative` the text is a delta added to the marker,
   * otherwise it is an absolute target. Nothing is written to history.
   */
  preview(raw, { relative = true } = {}) {
    const target = parseCoordinate(raw);
    const base = relative ? this.#marker : 0;
    const next = base + target;
    if (!Number.isSafeInteger(next) || Math.abs(next) > MAX_POSITION_MILLI) {
      throw new RangeError(`rehearsed position is out of range: ${next}`);
    }
    this.#draft = Object.freeze({
      milli: next,
      cells: next / 1000,
      text: formatCoordinate(next),
      relative,
      raw,
    });
    return this.#draft;
  }

  /** Commit the rehearsed position, appending it to history. */
  commitDraft(meta = undefined) {
    if (this.#draft === null) throw new Error('there is no rehearsed position');
    const entry = this.#ledger.commit(this.#draft.text, meta);
    this.#marker = entry.milli;
    this.#draft = null;
    return entry;
  }

  cancelDraft() {
    this.#draft = null;
  }

  /** Step through confirmed landings one at a time. */
  *review(from = 0, to = this.#ledger.count) {
    for (const entry of this.#ledger.slice(from, to)) {
      yield entry;
    }
  }

  /** A cut replay: same order and values as the full ledger. */
  replay(from = 0, to = this.#ledger.count) {
    return this.#ledger.replay(from, to);
  }

  positions() {
    return this.#ledger.entries;
  }

  /** Discard history, pending text, marker and errors. */
  reset() {
    this.#stream = new CoordinateStream();
    this.#ledger = new PositionLedger();
    this.#marker = 0;
    this.#draft = null;
    this.#errors = [];
  }

  #commitAll(rawTokens, meta = undefined) {
    const confirmed = [];
    const errors = [];
    for (const raw of rawTokens) {
      try {
        const entry = this.#ledger.commit(raw, meta);
        this.#marker = entry.milli;
        confirmed.push(entry);
      } catch (error) {
        errors.push({ raw, error });
      }
    }
    if (errors.length > 0) this.#errors.push(...errors);
    if (confirmed.length > 0) this.listeners.onConfirm?.(confirmed);
    if (rawTokens.length === 0) {
      this.listeners.onPendingChange?.(this.#stream.pending);
    }
    return { confirmed, errors };
  }
}

export { CoordinateStream, PositionLedger };
export {
  formatCoordinate,
  isZero,
  parseCoordinate,
  quantize,
  toCells,
  MILLI_PER_CELL,
} from './coord.js';

