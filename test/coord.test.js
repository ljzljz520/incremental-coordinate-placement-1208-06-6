import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MILLI_PER_CELL,
  formatCoordinate,
  isZero,
  parseCoordinate,
  quantize,
} from '../src/coord.js';

test('parses plain and signed decimals to milli-cells', () => {
  assert.equal(parseCoordinate('2.5'), 2500);
  assert.equal(parseCoordinate('2.05'), 2050);
  assert.equal(parseCoordinate('-2.5'), -2500);
  assert.equal(parseCoordinate('+3'), 3000);
  assert.equal(parseCoordinate('0'), 0);
  assert.equal(parseCoordinate('-0'), 0);
  assert.equal(parseCoordinate('-0.0'), 0);
});

test('parses exponent notation', () => {
  assert.equal(parseCoordinate('1e-3'), 1);
  assert.equal(parseCoordinate('2.5E+2'), 250000);
  assert.equal(parseCoordinate('-2.5e-1'), -250);
  assert.equal(parseCoordinate('1e3'), 1_000_000);
  assert.equal(parseCoordinate('5e-9'), 0);
  assert.equal(parseCoordinate('0e999'), 0);
});

test('rounds half away from zero on the 0.001 grid', () => {
  assert.equal(parseCoordinate('2.675'), 2675);
  assert.equal(parseCoordinate('2.6754'), 2675);
  assert.equal(parseCoordinate('2.6755'), 2676);
  assert.equal(parseCoordinate('-2.6755'), -2676);
  assert.equal(parseCoordinate('1.2345'), 1235);
  assert.equal(parseCoordinate('0.0005'), 1);
  assert.equal(parseCoordinate('-0.0005'), -1);
  assert.equal(parseCoordinate('0.0004'), 0);
  assert.equal(parseCoordinate('-0.0004'), 0);
});

test('minuscule magnitudes become positive zero', () => {
  for (const text of ['-0', '-0.0', '-0e5', '-.0', '-1e-9', '-0.00049']) {
    const milli = parseCoordinate(text);
    assert.equal(milli, 0);
    assert.equal(Object.is(milli, -0), false);
    assert.equal(isZero(milli), true);
  }
});

test('rejects malformed and out-of-range text', () => {
  for (const text of ['', ' ', 'abc', '2.5.1', '1e', '1e1.5', '.', 'e3', '--2']) {
    assert.throws(() => parseCoordinate(text), SyntaxError, text);
  }
  assert.throws(() => parseCoordinate('9e15'), RangeError);
  assert.throws(() => parseCoordinate(String(Number.MAX_SAFE_INTEGER)), RangeError);
  assert.throws(() => parseCoordinate(42), TypeError);
});

test('quantize accepts numbers without negative zero', () => {
  assert.equal(quantize(2.5), 2500);
  assert.equal(quantize(-0), 0);
  assert.equal(quantize(0.1), 100);
  assert.ok(Object.is(quantize(-0), 0));
});

test('formats milli-cells without negative zero or trailing zeros', () => {
  assert.equal(formatCoordinate(0), '0');
  assert.equal(formatCoordinate(-0), '0');
  assert.equal(formatCoordinate(2500), '2.5');
  assert.equal(formatCoordinate(2050), '2.05');
  assert.equal(formatCoordinate(2), '0.002');
  assert.equal(formatCoordinate(-2500), '-2.5');
  assert.equal(formatCoordinate(MILLI_PER_CELL), '1');
  assert.equal(formatCoordinate(1_000_000), '1000');
  assert.equal(formatCoordinate(1234), '1.234');
});

test('round trip text -> milli -> text is canonical and error bounded', () => {
  const samples = ['2.5', '2.05', '-2.05', '0', '1e-3', '-1e-3', '37.125'];
  for (const text of samples) {
    const milli = parseCoordinate(text);
    const formatted = formatCoordinate(milli);
    const again = parseCoordinate(formatted);
    assert.equal(again, milli, `${text} round-trip`);
    const value = Number(text);
    assert.ok(Math.abs(milli / 1000 - value) <= 0.0005 + 1e-12, text);
  }
});
