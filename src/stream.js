/**
 * Streaming coordinate tokenizer.
 *
 * Coordinates arrive in arbitrary text chunks and may be cut anywhere, even
 * between the decimal point and its digits. A token is only *confirmed* when
 * a delimiter (whitespace, comma or semicolon) terminates it, or when the
 * caller explicitly flushes the pending buffer. Reaching the end of the input
 * never confirms a trailing partial token, so a stream that stops after
 * "2.0" cannot put 2.0 into the ledger.
 */

export const DELIMITER_RE = /[ \t\r\n,;]+/;

export class CoordinateStream {
  #pending = '';
  #closed = false;

  /** The unconfirmed tail of the stream. */
  get pending() {
    return this.#pending;
  }

  get closed() {
    return this.#closed;
  }

  /**
   * Feed a text chunk. Returns the raw tokens terminated by delimiters in this
   * chunk. A token cut by the chunk boundary stays pending.
   */
  push(chunk) {
    if (this.#closed) throw new Error('stream is closed');
    if (typeof chunk !== 'string') {
      throw new TypeError(`chunk must be a string, got ${typeof chunk}`);
    }
    if (chunk === '') return [];

    const data = this.#pending + chunk;
    const parts = data.split(DELIMITER_RE);
    this.#pending = parts[parts.length - 1];

    const confirmed = [];
    const complete = parts.length - 1;
    for (let i = 0; i < complete; i += 1) {
      if (parts[i] !== '') confirmed.push(parts[i]);
    }
    return confirmed;
  }

  /** Confirm the pending token explicitly (for example on Enter). */
  flushPending() {
    if (this.#closed) throw new Error('stream is closed');
    if (this.#pending === '') return [];
    const token = this.#pending;
    this.#pending = '';
    return [token];
  }

  /**
   * Close the stream. Any unterminated tail is returned but deliberately not
   * confirmed. Further pushes are rejected.
   */
  end() {
    this.#closed = true;
    const unconfirmed = this.#pending;
    this.#pending = '';
    return { unconfirmed };
  }
}
