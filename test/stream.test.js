import test from 'node:test';
import assert from 'node:assert/strict';

import { CoordinateStream } from '../src/stream.js';

test('confirms tokens only at delimiters', () => {
  const stream = new CoordinateStream();
  assert.deepEqual(stream.push('2.5 '), ['2.5']);
  assert.deepEqual(stream.push('2.05'), []);
  assert.equal(stream.pending, '2.05');
  assert.deepEqual(stream.push(' '), ['2.05']);
  assert.equal(stream.pending, '');
});

test('a token split after the decimal point stays pending', () => {
  const stream = new CoordinateStream();
  const seen = [];
  for (const chunk of ['2.', '5', ' ', '2.0', '5', '\n']) {
    seen.push(...stream.push(chunk));
  }
  assert.deepEqual(seen, ['2.5', '2.05']);
  assert.equal(seen.includes('2.'), false);
  assert.equal(seen.includes('2.0'), false);
  assert.deepEqual(stream.end(), { unconfirmed: '' });
});

test('end never confirms the unterminated tail', () => {
  const stream = new CoordinateStream();
  assert.deepEqual(stream.push('2.5 2.0'), ['2.5']);
  assert.deepEqual(stream.end(), { unconfirmed: '2.0' });
  assert.throws(() => stream.push('5'), /closed/);
});

test('supports comma, semicolon and mixed whitespace delimiters', () => {
  const stream = new CoordinateStream();
  assert.deepEqual(stream.push('1.5,2.05;\t-3\r\n4'), ['1.5', '2.05', '-3']);
  assert.equal(stream.pending, '4');
});

test('consecutive and leading delimiters produce no empty tokens', () => {
  const stream = new CoordinateStream();
  assert.deepEqual(stream.push('  1.0  '), ['1.0']);
  assert.deepEqual(stream.push(',,2.0,,3.0,,'), ['2.0', '3.0']);
  assert.equal(stream.pending, '');
});

test('flushPending confirms an explicit tail only on request', () => {
  const stream = new CoordinateStream();
  stream.push('1.5 2.0');
  assert.deepEqual(stream.flushPending(), ['2.0']);
  assert.equal(stream.pending, '');
  assert.deepEqual(stream.flushPending(), []);
});

test('every cut position of a string yields the same tokens', () => {
  const text = '2.5 -2.05 1e-3 2.05\n';
  const expected = ['2.5', '-2.05', '1e-3', '2.05'];
  for (let cut = 1; cut < text.length; cut += 1) {
    const stream = new CoordinateStream();
    const tokens = [
      ...stream.push(text.slice(0, cut)),
      ...stream.push(text.slice(cut)),
      ...stream.flushPending(),
    ];
    assert.deepEqual(tokens, expected, `cut at ${cut}`);
  }
});
