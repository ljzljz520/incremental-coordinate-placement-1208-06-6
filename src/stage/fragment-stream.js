/**
 * Cut-anywhere record framing for stage cue fragments.
 *
 * Records are terminated by newline or semicolon runs. A chunk boundary may
 * fall at any character - inside the minus sign of a coordinate, inside a
 * decimal fraction, or between the characters of a Chinese actor name - and
 * the unfinished tail is kept in the pending buffer until the terminator (or
 * an explicit flush) reassembles the whole record. Reaching the end of input
 * never confirms a trailing record, matching the upstream CoordinateStream
 * contract.
 */

export const RECORD_TERMINATOR_RE = /[\r\n;]+/;

export class RecordFragmentStream {
  #pending = '';
  #closed = false;
  #terminatorRe;

  constructor({ terminator = RECORD_TERMINATOR_RE } = {}) {
    this.#terminatorRe = terminator;
  }

  /** The unconfirmed tail of the current record. */
  get pending() {
    return this.#pending;
  }

  get closed() {
    return this.#closed;
  }

  /**
   * Feed a text chunk. Returns the complete raw record strings terminated by
   * framing marks in this chunk, in arrival order. A record cut by the chunk
   * boundary stays pending.
   */
  push(chunk) {
    if (this.#closed) throw new Error('record stream is closed');
    if (typeof chunk !== 'string') {
      throw new TypeError(`chunk must be a string, got ${typeof chunk}`);
    }
    if (chunk === '') return [];

    const data = this.#pending + chunk;
    const parts = data.split(this.#terminatorRe);
    this.#pending = parts[parts.length - 1];

    const records = [];
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (parts[i].trim() !== '') records.push(parts[i]);
    }
    return records;
  }

  /** Confirm the pending record explicitly (e.g. end of a batch). */
  flushPending() {
    if (this.#closed) throw new Error('record stream is closed');
    const pending = this.#pending;
    this.#pending = '';
    return pending.trim() === '' ? [] : [pending];
  }

  /** Close the stream; the unterminated tail is reported but not confirmed. */
  end() {
    this.#closed = true;
    const unconfirmed = this.#pending;
    this.#pending = '';
    return { unconfirmed };
  }
}

/**
 * Two independent wing channels sharing one ingestion path. Each route owns
 * its own reassembly buffer, so chunks of the left and right streams may be
 * interleaved arbitrarily without cross-contamination.
 */
export class RouteMux {
  #streams = new Map();

  constructor(routes = ['L', 'R']) {
    for (const route of routes) {
      const key = String(route).toUpperCase() === 'R' ? 'R' : 'L';
      this.#streams.set(key, new RecordFragmentStream());
    }
  }

  stream(route) {
    const key = normalizeMuxRoute(route);
    const stream = this.#streams.get(key);
    if (!stream) throw new RangeError(`unknown route ${JSON.stringify(route)}`);
    return stream;
  }

  getPending(route) {
    return this.stream(route).pending;
  }

  /** Feed one tagged chunk; returns `{ route, text }` records in order. */
  feed(route, chunk) {
    const key = normalizeMuxRoute(route);
    const texts = this.#streams.get(key).push(chunk);
    return texts.map((text) => ({ route: key, text }));
  }

  /** Explicitly confirm the tail of one route. */
  flush(route) {
    const key = normalizeMuxRoute(route);
    return this.#streams.get(key).flushPending().map((text) => ({ route: key, text }));
  }

  /** Confirm every route's tail; returns records grouped in route order. */
  flushAll() {
    const out = [];
    for (const [route, stream] of this.#streams) {
      for (const text of stream.flushPending()) out.push({ route, text });
    }
    return out;
  }

  endAll() {
    const result = {};
    for (const [route, stream] of this.#streams) result[route] = stream.end();
    return result;
  }
}

function normalizeMuxRoute(route) {
  const raw = String(route ?? '').trim();
  const upper = raw.toUpperCase();
  if (upper === 'L' || upper === 'LEFT' || raw === '左' || raw === '左侧台') return 'L';
  if (upper === 'R' || upper === 'RIGHT' || raw === '右' || raw === '右侧台') return 'R';
  throw new RangeError(`unknown route ${JSON.stringify(route)}`);
}
