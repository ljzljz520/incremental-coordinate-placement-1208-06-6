/**
 * Exact decimal coordinates on a 0.001-cell grid.
 *
 * Coordinates are stored as integers in milli-cells (1 cell = 1000 milli).
 * Parsing goes through the decimal text directly, so "2.675" becomes 2675
 * without a floating-point multiply. Rounding is half away from zero and the
 * absolute error is therefore at most 0.0005 cell, well inside the 0.001-cell
 * contract. Any value that rounds to zero becomes the integer +0, so -0 and 0
 * are the same landing point.
 */

export const MILLI_PER_CELL = 1000;
export const MAX_MILLI = Number.MAX_SAFE_INTEGER;

const COORDINATE_RE = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?)(\d+))?$/;

function fail(token, kind, message) {
  const Ctor = kind === 'range' ? RangeError : SyntaxError;
  throw new Ctor(`${message}: ${JSON.stringify(token)}`);
}

/**
 * Convert a decimal coordinate string to a milli-cell integer.
 * Accepts forms such as "2.5", "2.", ".5", "-0", "1e-3", "2.5E+2".
 * Throws SyntaxError for malformed text and RangeError when the result
 * cannot be represented as a safe integer.
 */
export function parseCoordinate(token) {
  if (typeof token !== 'string') {
    throw new TypeError(`coordinate must be a string, got ${typeof token}`);
  }

  const text = token.trim();
  if (text === '') fail(token, 'syntax', 'empty coordinate');

  const match = COORDINATE_RE.exec(text);
  if (!match) fail(token, 'syntax', 'invalid coordinate');

  const [, sign, intDigits, fracGroup, expSign, expDigits] = match;
  const fracDigits = fracGroup ?? '';
  if (intDigits === '' && fracDigits === '') {
    fail(token, 'syntax', 'invalid coordinate');
  }

  const allDigits = intDigits + fracDigits;
  const significant = allDigits.replace(/^0+/, '');
  if (significant === '') return 0;

  let exponent = 0;
  if (expDigits !== undefined) {
    const magnitude = Number(expDigits);
    if (!Number.isFinite(magnitude)) {
      // The coefficient is non-zero. An infinite positive exponent overflows,
      // an infinite negative exponent underflows to zero.
      if (expSign === '-') return 0;
      fail(token, 'range', 'coordinate is out of range');
    }
    exponent = (expSign === '-' ? -magnitude : magnitude);
  }

  // value * 1000 == significant * 10^shift
  const shift = exponent + 3 - fracDigits.length;
  const negative = sign === '-';

  let magnitude;

  if (shift >= 0) {
    if (significant.length + shift > 16) {
      fail(token, 'range', 'coordinate is out of range');
    }
    const scaledText = significant + '0'.repeat(shift);
    magnitude = BigInt(scaledText);
    if (magnitude > BigInt(MAX_MILLI)) {
      fail(token, 'range', 'coordinate is out of range');
    }
  } else {
    const drop = -shift;
    if (drop > significant.length) {
      // Below 0.1 milli-cell, which rounds to zero.
      return 0;
    }

    const headLength = significant.length - drop;
    if (headLength > 16) {
      fail(token, 'range', 'coordinate is out of range');
    }

    const head = headLength === 0 ? '0' : significant.slice(0, headLength);
    const roundingDigit = significant[headLength];
    magnitude = BigInt(head);
    if (roundingDigit >= '5') magnitude += 1n;
    if (magnitude > BigInt(MAX_MILLI)) {
      fail(token, 'range', 'coordinate is out of range');
    }
  }

  if (magnitude === 0n) return 0;
  return (negative ? -1 : 1) * Number(magnitude);
}

/**
 * Convert a finite number (or decimal string) to milli-cells using its
 * shortest decimal representation. -0 is normalised to +0.
 */
export function quantize(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new RangeError(`coordinate must be finite, got ${value}`);
    }
    return parseCoordinate(String(value));
  }
  return parseCoordinate(value);
}

/** Convert milli-cell integer back to cell units as a number. */
export function toCells(milli) {
  assertMilli(milli);
  return milli / MILLI_PER_CELL;
}

/**
 * Canonical text for a milli-cell integer. Trailing fractional zeros are
 * removed, zero is always "0", and no "-0" can be produced.
 */
export function formatCoordinate(milli) {
  assertMilli(milli);
  if (milli === 0) return '0';

  const negative = milli < 0;
  const abs = Math.abs(milli);
  const digits = String(abs).padStart(4, '0');
  const intPart = digits.slice(0, -3);
  const fracPart = digits.slice(-3).replace(/0+$/, '');
  const body = fracPart === '' ? intPart : `${intPart}.${fracPart}`;
  return negative ? `-${body}` : body;
}

/** True when the value would display as zero. */
export function isZero(milli) {
  assertMilli(milli);
  return milli === 0;
}

function assertMilli(milli) {
  if (!Number.isInteger(milli) || !Number.isSafeInteger(milli)) {
    throw new TypeError(`expected a safe milli-cell integer, got ${milli}`);
  }
}
