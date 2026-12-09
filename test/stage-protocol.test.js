import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseRecord,
  encodeRecord,
  normalizeSide,
  normalizeColor,
  colorCss,
  markKey,
  tokenizeRecord,
  messageSignature,
  PASS_LIMIT_MC,
} from '../src/stage/protocol.js';
import { parseCoordinate } from '../src/coord.js';

test('side aliases normalise to L/R including Chinese wing names', () => {
  for (const token of ['L', 'l', 'LEFT', 'left', '左', '左侧', '左侧台', '舞台左侧', '上场门']) {
    assert.equal(normalizeSide(token), 'L', token);
  }
  for (const token of ['R', 'r', 'RIGHT', 'right', '右', '右侧', '右侧台', '舞台右侧', '下场门']) {
    assert.equal(normalizeSide(token), 'R', token);
  }
  assert.throws(() => normalizeSide('中'), /unknown side/);
  assert.throws(() => normalizeSide(''), /empty side/);
});

test('colours accept hex (with 3-digit expansion) and Chinese label names', () => {
  assert.equal(normalizeColor('#D7263D'), '#d7263d');
  assert.equal(normalizeColor('#fff'), '#ffffff');
  assert.equal(normalizeColor('朱红'), '#d7263d');
  assert.equal(normalizeColor('靛蓝'), '#2a4d8f');
  assert.equal(normalizeColor('not-a-colour'), 'not-a-colour');
  assert.match(colorCss('朱红'), /^#d7263d$/);
  assert.match(colorCss('weird'), /^hsl\(/);
});

test('compact cue record parses actor names, negative decimals and colour', () => {
  const msg = parseRecord('L|CUE L-007 林夏 左 #D7263D -12.50 3.25');
  assert.equal(msg.kind, 'cue');
  assert.equal(msg.route, 'L');
  assert.equal(msg.side, 'L');
  assert.equal(msg.markId, 'L-007');
  assert.equal(msg.actor, '林夏');
  assert.equal(msg.color, '#d7263d');
  assert.equal(msg.xMilli, parseCoordinate('-12.50'));
  assert.equal(msg.xMilli, -12500);
  assert.equal(msg.yMilli, 3250);
  assert.equal(msg.xText, '-12.50');
});

test('records without a prefix take the delivery route and explicit side field wins', () => {
  const msg = parseRecord('CUE R-01 王芳 R #2A4D8F 1 2', { route: 'left' });
  assert.equal(msg.route, 'R');
  assert.equal(msg.side, 'R');

  const measure = parseRecord('MEASURE L-007 12.5 -3.2', { route: '右' });
  assert.equal(measure.side, 'R');
  assert.equal(measure.xMilli, 12500);
  assert.equal(measure.yMilli, -3200);
});

test('key=value and Chinese op/field spellings parse', () => {
  const msg = parseRecord('贴位 id=R-09 actor=赵一鸣 侧台=右侧台 颜色=靛蓝 x=8.0 y=-4.5');
  assert.equal(msg.kind, 'cue');
  assert.equal(msg.markId, 'R-09');
  assert.equal(msg.actor, '赵一鸣');
  assert.equal(msg.side, 'R');
  assert.equal(msg.color, '#2a4d8f');
  assert.equal(msg.yMilli, -4500);

  const cancel = parseRecord('撤单 编号=L-002', { route: 'L' });
  assert.equal(cancel.kind, 'cancel');
  assert.equal(cancel.markId, 'L-002');
  assert.equal(cancel.side, 'L');
});

test('revise parses move-only and colour-changing forms', () => {
  const move = parseRecord('R|REVISE R-03 10.25 -0.5');
  assert.equal(move.kind, 'revise');
  assert.equal(move.xMilli, 10250);
  assert.equal(move.yMilli, -500);
  assert.equal(move.color, null);

  const recolor = parseRecord('L|改签 L-04 1 2 朱红');
  assert.equal(recolor.kind, 'revise');
  assert.equal(recolor.color, '#d7263d');
});

test('quoted actor names may contain spaces', () => {
  const tokens = tokenizeRecord('CUE M-1 "张 三" L #000000 1 2');
  assert.deepEqual(tokens, ['CUE', 'M-1', '张 三', 'L', '#000000', '1', '2']);
  const msg = parseRecord('CUE M-1 "张 三" L #000000 1 2');
  assert.equal(msg.actor, '张 三');
  assert.throws(() => tokenizeRecord('CUE M-1 "unterminated'), /unterminated/);
});

test('malformed records throw with the raw line in the message', () => {
  assert.throws(() => parseRecord(''), /empty record/);
  assert.throws(() => parseRecord('NOPE x y'), /unknown record op/);
  assert.throws(() => parseRecord('CUE M-1 演员 L #fff not-a-number 2'), /bad x coordinate/);
  assert.throws(() => parseRecord('CUE M-1 演员 中 #fff 1 2'), /unknown side/);
  assert.throws(
    () => parseRecord('CUE id=M-1 侧台=L 颜色=#fff x=1 y=2'),
    /missing actor/,
  );
});

test('encode -> parse round trip keeps ids, coordinates and order tokens', () => {
  const original = parseRecord('L|CUE L-001 林夏 左 朱红 -2.6755 0.0005');
  const line = encodeRecord(original);
  assert.match(line, /^L\|CUE L-001 林夏 L #d7263d /);
  const again = parseRecord(line);
  assert.deepEqual(messageSignature(again), messageSignature(original));
  assert.equal(again.xMilli, -2676);
  assert.equal(again.yMilli, 1);

  const cancelLine = encodeRecord({ kind: 'cancel', route: 'R', side: 'R', markId: 'R-09' });
  assert.equal(cancelLine, 'R|CANCEL R-09');
  assert.deepEqual(messageSignature(parseRecord(cancelLine)), ['cancel', 'R-09', 'R']);
});

test('markKey scopes identical ids by side', () => {
  assert.equal(markKey('左', 'DUP'), 'L:DUP');
  assert.equal(markKey('右', 'DUP'), 'R:DUP');
  assert.notEqual(markKey('L', 'DUP'), markKey('R', 'DUP'));
  assert.equal(PASS_LIMIT_MC, 1000);
});
