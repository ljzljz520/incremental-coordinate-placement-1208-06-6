/**
 * Stage cue-ticket wire protocol.
 *
 * A 走位调用 (blocking call) is one record line carrying the mark identity and
 * the stage data. Canonical compact forms (the fixture emits these):
 *
 *   L|CUE     <markId> <actor> <side> <color> <x> <y>
 *   L|MEASURE <markId> <x> <y>
 *   L|CANCEL  <markId>
 *   L|REVISE  <markId> <x> <y> [<color>]
 *
 * The `L|` / `R|` channel prefix is optional when the record is delivered
 * through a per-wing channel API. Fields may alternatively be written as
 * `key=value` / `key:value` pairs, and op/field words accept Chinese aliases
 * (贴位 / 实测 / 撤单 / 改签 / 演员 / 侧台 / 颜色 ...).
 *
 * Coordinates are centimetre decimals parsed through the upstream exact decimal
 * parser into milli-centimetre integers (1 cm = 1000 mc). A record is only
 * decoded after its framing terminator is reassembled, so cuts inside a minus
 * sign, decimal point or actor name can never yield a half-parsed field.
 */

import { formatCoordinate, parseCoordinate } from '../coord.js';

export const UNIT_CM = 'cm';
export const MILLI_PER_CM = 1000;
/** A returned mark passes (过关) when radial placement error is <= 1 cm. */
export const PASS_LIMIT_MC = 1000;

export const SIDE_LEFT = 'L';
export const SIDE_RIGHT = 'R';

const SIDE_ALIASES = new Map([
  ['L', SIDE_LEFT],
  ['l', SIDE_LEFT],
  ['LEFT', SIDE_LEFT],
  ['LEFTSTAGE', SIDE_LEFT],
  ['STAGELEFT', SIDE_LEFT],
  ['左', SIDE_LEFT],
  ['左侧', SIDE_LEFT],
  ['左边', SIDE_LEFT],
  ['左台', SIDE_LEFT],
  ['左侧台', SIDE_LEFT],
  ['舞台左', SIDE_LEFT],
  ['舞台左侧', SIDE_LEFT],
  ['上场门', SIDE_LEFT],
  ['R', SIDE_RIGHT],
  ['r', SIDE_RIGHT],
  ['RIGHT', SIDE_RIGHT],
  ['RIGHTSTAGE', SIDE_RIGHT],
  ['STAGERIGHT', SIDE_RIGHT],
  ['右', SIDE_RIGHT],
  ['右侧', SIDE_RIGHT],
  ['右边', SIDE_RIGHT],
  ['右台', SIDE_RIGHT],
  ['右侧台', SIDE_RIGHT],
  ['舞台右', SIDE_RIGHT],
  ['舞台右侧', SIDE_RIGHT],
  ['下场门', SIDE_RIGHT],
]);

export const SIDE_LABEL = { [SIDE_LEFT]: '左侧台', [SIDE_RIGHT]: '右侧台' };

export function normalizeSide(token) {
  if (token === null || token === undefined) {
    throw new TypeError('side is required');
  }
  const raw = String(token).trim();
  if (raw === '') throw new SyntaxError('empty side');
  const hit = SIDE_ALIASES.get(raw) ?? SIDE_ALIASES.get(raw.toUpperCase());
  if (!hit) throw new SyntaxError(`unknown side: ${JSON.stringify(raw)}`);
  return hit;
}

/** Route ids are the two wing channels; normalise any alias to L/R. */
export const normalizeRoute = normalizeSide;

/** Deterministic label palette used by the generated 600-slip fixture. */
export const LABEL_PALETTE = [
  { id: 'zhuhong', name: '朱红', hex: '#D7263D' },
  { id: 'dianlan', name: '靛蓝', hex: '#2A4D8F' },
  { id: 'songlv', name: '松绿', hex: '#0E6B5C' },
  { id: 'tenghuang', name: '藤黄', hex: '#E0A100' },
  { id: 'zitan', name: '紫檀', hex: '#6A4C93' },
  { id: 'qingbi', name: '青碧', hex: '#1B998B' },
  { id: 'shanhu', name: '珊瑚', hex: '#FF6B6B' },
  { id: 'dailan', name: '黛蓝', hex: '#1D2F53' },
  { id: 'zheshi', name: '赭石', hex: '#B5651D' },
  { id: 'pinhong', name: '品红', hex: '#C2185B' },
  { id: 'yuebai', name: '月白', hex: '#5B8EAF' },
  { id: 'canghuang', name: '苍黄', hex: '#C9A227' },
];

const COLOR_BY_NAME = new Map();
for (const c of LABEL_PALETTE) {
  COLOR_BY_NAME.set(c.name, c.hex);
  COLOR_BY_NAME.set(c.id, c.hex);
  COLOR_BY_NAME.set(c.hex.toLowerCase(), c.hex);
}

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * Resolve a label colour token to a canonical `#rrggbb` when possible.
 * Unknown tokens are returned trimmed so the board keeps the raw label.
 */
export function normalizeColor(token) {
  if (token === null || token === undefined) return null;
  const raw = String(token).trim();
  if (raw === '') return null;
  const named = COLOR_BY_NAME.get(raw) ?? COLOR_BY_NAME.get(raw.toLowerCase());
  if (named) return named.toLowerCase();
  if (HEX_RE.test(raw)) {
    if (raw.length === 4) {
      return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toLowerCase();
    }
    return raw.toLowerCase();
  }
  return raw;
}

const CSS_NAMED_COLORS = new Set([
  'red', 'green', 'blue', 'white', 'black', 'gray', 'grey', 'yellow', 'orange',
  'purple', 'pink', 'brown', 'cyan', 'magenta', 'teal', 'navy', 'gold', 'silver',
  'lime', 'maroon', 'olive', 'aqua', 'fuchsia', 'coral', 'salmon', 'crimson',
  'indigo', 'violet', 'turquoise', 'tan', 'khaki', 'beige', 'ivory', 'azure',
]);

/** Any colour-ish token becomes a CSS colour, falling back to a stable hue. */
export function colorCss(token) {
  const canonical = normalizeColor(token);
  if (canonical && /^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(canonical)) return canonical;
  if (typeof canonical === 'string' && CSS_NAMED_COLORS.has(canonical.toLowerCase())) {
    return canonical.toLowerCase();
  }
  return `hsl(${hashString(String(token ?? 'label')) % 360} 62% 45%)`;
}

export function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function markKey(side, markId) {
  return `${normalizeSide(side)}:${String(markId).trim()}`;
}

const OP_ALIASES = new Map([
  ['CUE', 'cue'], ['CU', 'cue'], ['CALL', 'cue'], ['MARK', 'cue'],
  ['PLACE', 'cue'], ['PLANT', 'cue'],
  ['贴位', 'cue'], ['贴点', 'cue'], ['走位', 'cue'], ['走位单', 'cue'],
  ['走位签', 'cue'], ['下发', 'cue'],
  ['MEASURE', 'measure'], ['MEAS', 'measure'], ['RETURN', 'measure'],
  ['BACK', 'measure'], ['实测', 'measure'], ['丈量', 'measure'],
  ['回传', 'measure'], ['交回', 'measure'],
  ['CANCEL', 'cancel'], ['CAN', 'cancel'], ['DEL', 'cancel'],
  ['DROP', 'cancel'], ['撤单', 'cancel'], ['撤销', 'cancel'], ['取消', 'cancel'],
  ['REVISE', 'revise'], ['REV', 'revise'], ['CHANGE', 'revise'],
  ['UPDATE', 'revise'], ['改签', 'revise'], ['修改', 'revise'],
]);

const FIELD_ALIASES = {
  id: 'markId', markid: 'markId', mark: 'markId', mid: 'markId', code: 'markId',
  编号: 'markId', 贴位编号: 'markId', 位号: 'markId', 点号: 'markId',
  actor: 'actor', name: 'actor', performer: 'actor',
  演员: 'actor', 姓名: 'actor', 角色: 'actor',
  side: 'side', wing: 'side', route: 'side',
  侧台: 'side', 方位: 'side', 左右: 'side',
  color: 'color', colour: 'color', label: 'color', tag: 'color',
  颜色: 'color', 标色: 'color', 领标: 'color', 色: 'color',
  x: 'x', xcoord: 'x', px: 'x', xpos: 'x', 横坐标: 'x', 横向: 'x',
  y: 'y', ycoord: 'y', py: 'y', ypos: 'y', 纵坐标: 'y', 纵向: 'y', 前后: 'y',
  op: 'kind', kind: 'kind', type: 'kind', action: 'kind', 操作: 'kind', 类型: 'kind',
};

// Optional channel prefix: `L|...`, `R:...`, `[左] ...`, `左侧台|...`.
const ROUTE_PREFIX_RE = /^(?:\[(?<bracket>[^\]]+)\]|(?<tag>[A-Za-z一-鿿]+)\s*[:|])\s*/;

/** Split a record line into tokens, honouring double-quoted names. */
export function tokenizeRecord(line) {
  if (typeof line !== 'string') {
    throw new TypeError(`record must be a string, got ${typeof line}`);
  }
  const tokens = [];
  let current = '';
  let quoted = false;
  let hasToken = false;

  const push = () => {
    if (hasToken) tokens.push(current);
    current = '';
    hasToken = false;
  };

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') quoted = false;
      else current += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      hasToken = true;
    } else if (ch === ' ' || ch === '\t' || ch === ',' || ch === '\r') {
      push();
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (quoted) throw new SyntaxError(`unterminated quoted field in record: ${JSON.stringify(line)}`);
  push();
  return tokens;
}

function extractRoutePrefix(line) {
  const match = ROUTE_PREFIX_RE.exec(line);
  if (!match) return { route: null, rest: line };
  const tag = (match.groups.bracket ?? match.groups.tag).trim();
  try {
    return { route: normalizeSide(tag), rest: line.slice(match[0].length) };
  } catch {
    return { route: null, rest: line };
  }
}

function isKeyValueToken(token) {
  return /^[^=:]+[=:]/.test(token);
}

function splitKeyValue(token) {
  const idx = token.search(/[=:]/);
  const key = token.slice(0, idx).trim().toLowerCase();
  const value = token.slice(idx + 1).trim();
  return [FIELD_ALIASES[key] ?? key, value];
}

function toMilli(value, field, raw) {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new SyntaxError(`missing ${field} coordinate in record: ${JSON.stringify(raw)}`);
  }
  try {
    return parseCoordinate(String(value).trim());
  } catch (error) {
    throw new SyntaxError(`bad ${field} coordinate ${JSON.stringify(value)}: ${error.message}`);
  }
}

function resolveOp(token) {
  if (token === undefined || token === null) return null;
  const raw = String(token).trim();
  return OP_ALIASES.get(raw) ?? OP_ALIASES.get(raw.toUpperCase()) ?? null;
}

/**
 * Parse one complete record line into a frozen message.
 * `defaultRoute` is the channel that delivered the chunk (L/R); an explicit
 * `L|` / `[左]` prefix inside the line takes precedence.
 */
export function parseRecord(line, { route = null } = {}) {
  if (typeof line !== 'string') {
    throw new TypeError(`record must be a string, got ${typeof line}`);
  }
  const trimmed = line.trim();
  if (trimmed === '') throw new SyntaxError('empty record');

  const prefix = extractRoutePrefix(trimmed);
  const defaultSide = route === null || route === undefined ? null : normalizeRoute(route);
  const side = prefix.route ?? defaultSide;

  const tokens = tokenizeRecord(prefix.rest);
  if (tokens.length === 0) throw new SyntaxError(`empty record: ${JSON.stringify(line)}`);

  const hasKV = tokens.some(isKeyValueToken);
  const fields = {};
  let positional = [];
  let kind;

  if (hasKV) {
    for (const token of tokens) {
      if (isKeyValueToken(token)) {
        const [key, value] = splitKeyValue(token);
        fields[key] = value;
      } else {
        positional.push(token);
      }
    }
    kind = resolveOp(fields.kind ?? positional.shift());
  } else {
    kind = resolveOp(tokens[0]);
    positional = tokens.slice(1);
  }

  if (!kind) {
    throw new SyntaxError(`unknown record op ${JSON.stringify(tokens[0])}: ${JSON.stringify(line)}`);
  }

  const field = (name, index) => (fields[name] !== undefined ? fields[name] : positional[index] ?? null);
  const markId = field('markId', 0);
  if (!markId) throw new SyntaxError(`record missing mark id: ${JSON.stringify(line)}`);

  // Side can come from the channel prefix/delivery route, an explicit `side=`
  // field, or the cue's positional slot 2 (`CUE id actor SIDE color x y`).
  let resolvedSide = side;
  const explicitSide = fields.side !== undefined
    ? fields.side
    : kind === 'cue' ? positional[2] : null;
  if (explicitSide !== null && explicitSide !== undefined && String(explicitSide).trim() !== '') {
    resolvedSide = normalizeSide(explicitSide);
  }
  if (!resolvedSide) throw new SyntaxError(`record missing side/channel: ${JSON.stringify(line)}`);

  // The message's channel identity is the side the record itself declares
  // (prefix or body field/position); the delivery route only supplies the
  // default when the line is silent about its wing.
  const base = {
    kind,
    route: resolvedSide,
    side: resolvedSide,
    markId: String(markId).trim(),
    raw: trimmed,
  };

  if (kind === 'cancel') {
    return Object.freeze({ ...base });
  }

  if (kind === 'measure') {
    const xText = field('x', 1);
    const yText = field('y', 2);
    const xMilli = toMilli(xText, 'x', line);
    const yMilli = toMilli(yText, 'y', line);
    return Object.freeze({
      ...base,
      xText: String(xText).trim(),
      yText: String(yText).trim(),
      xMilli,
      yMilli,
    });
  }

  if (kind === 'revise') {
    const xText = field('x', 1);
    const yText = field('y', 2);
    const colorToken = field('color', 3);
    const xMilli = toMilli(xText, 'x', line);
    const yMilli = toMilli(yText, 'y', line);
    const color = normalizeColor(colorToken);
    return Object.freeze({
      ...base,
      actor: fields.actor !== undefined ? String(fields.actor).trim() : null,
      color,
      colorCss: color ? colorCss(color) : null,
      xText: String(xText).trim(),
      yText: String(yText).trim(),
      xMilli,
      yMilli,
    });
  }

  // cue: full identity + planned position + label colour.
  const actor = field('actor', 1);
  if (!actor) throw new SyntaxError(`record missing actor name: ${JSON.stringify(line)}`);
  const colorToken = field('color', 3);
  const xText = field('x', 4);
  const yText = field('y', 5);
  const xMilli = toMilli(xText, 'x', line);
  const yMilli = toMilli(yText, 'y', line);
  const color = normalizeColor(colorToken) ?? `#${hashString(base.key ?? base.markId).toString(16).padStart(6, '0')}`;

  return Object.freeze({
    ...base,
    actor: String(actor).trim(),
    color,
    colorCss: colorCss(color),
    xText: String(xText).trim(),
    yText: String(yText).trim(),
    xMilli,
    yMilli,
  });
}

/** Canonical single-line encoding of a message (the format the fixture emits). */
export function encodeRecord(message) {
  const prefix = message.route === SIDE_RIGHT || message.side === SIDE_RIGHT
    ? 'R|'
    : message.route === SIDE_LEFT || message.side === SIDE_LEFT
      ? 'L|'
      : '';
  const pos = () => `${formatCoordinate(message.xMilli)} ${formatCoordinate(message.yMilli)}`;
  switch (message.kind) {
    case 'cue':
      return `${prefix}CUE ${message.markId} ${message.actor} ${message.side} ${message.color ?? colorForMark(message.markId)} ${pos()}`;
    case 'measure':
      return `${prefix}MEASURE ${message.markId} ${pos()}`;
    case 'cancel':
      return `${prefix}CANCEL ${message.markId}`;
    case 'revise':
      return message.color
        ? `${prefix}REVISE ${message.markId} ${pos()} ${message.color}`
        : `${prefix}REVISE ${message.markId} ${pos()}`;
    default:
      throw new Error(`cannot encode unknown kind ${message.kind}`);
  }
}

function colorForMark(markId) {
  return `#${(hashString(markId) % 0xffffff).toString(16).padStart(6, '0')}`;
}

/**
 * Order-insensitive structural signature used by the cut/mix equivalence
 * checks: id, coordinates and per-channel event order are compared as plain
 * tuples, never as rendered text.
 */
export function messageSignature(message) {
  switch (message.kind) {
    case 'cancel':
      return ['cancel', message.markId, message.side];
    case 'measure':
      return ['measure', message.markId, message.side, message.xMilli, message.yMilli];
    case 'revise':
      return [
        'revise', message.markId, message.side,
        message.actor ?? null, message.color ?? null,
        message.xMilli ?? null, message.yMilli ?? null,
      ];
    case 'cue':
    default:
      return [
        'cue', message.markId, message.side, message.actor,
        message.color, message.xMilli, message.yMilli,
      ];
  }
}
