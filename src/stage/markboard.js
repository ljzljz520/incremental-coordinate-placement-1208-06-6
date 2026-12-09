/**
 * StageMarkBoard - the downstream theatre scene of the whiteboard bench.
 *
 * It owns the two wing fragment streams (RouteMux), the append-only event log
 * and the reduced ticket/verification state. Chunks are fed as they arrive;
 * every complete record is decoded and applied immediately and listeners are
 * notified (边收边出). The board is event-sourced: `sceneAt(seq)` projects
 * the stage exactly as it was after event `seq`.
 */

import { parseCoordinate } from '../coord.js';
import {
  PASS_LIMIT_MC,
  colorCss as colorCssValue,
  markKey,
  messageSignature,
  normalizeColor,
  normalizeSide as normalizeSideValue,
  parseRecord,
} from './protocol.js';
import { RouteMux } from './fragment-stream.js';
import { reduceEvent } from './reducer.js';
import { projectScene, sceneHash } from './scene.js';
import { summarizeRows } from './verify.js';

export class StageMarkBoard {
  #events = [];
  #tickets = new Map();
  #rows = [];
  #routeSeq = new Map();
  #errors = [];
  #mux = new RouteMux(['L', 'R']);
  #listeners = new Set();
  #passLimitMc;

  constructor({ passLimitMc = PASS_LIMIT_MC, listeners = null } = {}) {
    this.#passLimitMc = passLimitMc;
    if (listeners && typeof listeners.onEvent === 'function') {
      this.addListener(listeners.onEvent);
    }
  }

  /** Subscribe to committed events; returns an unsubscribe function. */
  addListener(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  get eventCount() {
    return this.#events.length;
  }

  /** The append-only event log (frozen event objects). */
  get events() {
    return this.#events.slice();
  }

  get errors() {
    return this.#errors.slice();
  }

  get pendingByRoute() {
    return { L: this.#mux.getPending('L'), R: this.#mux.getPending('R') };
  }

  get mux() {
    return this.#mux;
  }

  /**
   * Feed one tagged raw chunk from a wing channel. Complete records are parsed
   * and applied immediately; per-record failures are isolated and reported so
   * one bad line never drops the rest of the stream.
   */
  feed(route, chunk) {
    const records = this.#mux.feed(route, chunk);
    return this.#ingestRecords(records);
  }

  /** Feed `[{ route, chunk }, ...]` mixed items, preserving each route order. */
  feedMixed(items) {
    const allEvents = [];
    const allErrors = [];
    let recordCount = 0;
    for (const item of items) {
      const result = this.feed(item.route, item.chunk);
      recordCount += result.records;
      allEvents.push(...result.events);
      allErrors.push(...result.errors);
    }
    return { records: recordCount, events: allEvents, errors: allErrors };
  }

  /** Confirm unterminated tails of both channels (explicit end of batch). */
  flush() {
    return this.#ingestRecords(this.#mux.flushAll());
  }

  /** Feed a whole route string in one call (reference / batch loading). */
  loadRoute(route, text, { flush = true } = {}) {
    const fed = this.feed(route, text);
    if (flush) {
      const flushed = this.flush();
      return {
        records: fed.records + flushed.records,
        events: [...fed.events, ...flushed.events],
        errors: [...fed.errors, ...flushed.errors],
      };
    }
    return fed;
  }

  /** Parse and apply one complete raw record line; throws on parse failure. */
  ingestRecord(text, route = null) {
    const message = parseRecord(text, { route });
    return this.applyMessage(message);
  }

  /** Assign sequence numbers to a freshly decoded message and append it. */
  applyMessage(message) {
    const route = message.route ?? message.side ?? null;
    const routeSeq = this.#routeSeq.get(route) ?? 0;
    this.#routeSeq.set(route, routeSeq + 1);
    const event = Object.freeze({ ...message, seq: this.#events.length, routeSeq });
    return this.#append(event);
  }

  /**
   * Apply an event that already carries its server-assigned `seq` (a replica
   * consuming SSE broadcasts). State reduction is identical to the origin.
   */
  applyEvent(event) {
    if (!Number.isInteger(event.seq)) {
      throw new TypeError('replica event must carry an integer seq');
    }
    return this.#append(Object.freeze({ ...event }));
  }

  /** Create and apply a structured revise/cancel/measure without raw text. */
  applyStructured(kind, fields) {
    const message = buildMessage(kind, fields);
    return this.applyMessage(message);
  }

  ticket(sideOrKey, markId = undefined) {
    const key = markId === undefined ? String(sideOrKey) : markKey(sideOrKey, markId);
    const ticket = this.#tickets.get(key);
    return ticket ? snapshotTicket(ticket) : null;
  }

  listTickets({ side = null, actor = null, q = null, status = null } = {}) {
    const out = [];
    for (const ticket of this.#tickets.values()) {
      if (side && ticket.side !== normalizeSideLoose(side)) continue;
      if (actor !== null && ticket.actor !== actor) continue;
      if (status && ticket.status !== status) continue;
      if (q) {
        const needle = String(q).toLowerCase();
        const hay = `${ticket.markId} ${ticket.actor ?? ''} ${ticket.color ?? ''}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      out.push(snapshotTicket(ticket));
    }
    return out.sort((a, b) => {
      if (a.side !== b.side) return a.side < b.side ? -1 : 1;
      return a.markId.localeCompare(b.markId, 'zh-Hans-CN', { numeric: true });
    });
  }

  /** Verification rows in measure-event order (the acceptance window). */
  rows() {
    return this.#rows.slice();
  }

  summary() {
    return { ...summarizeRows(this.#rows), cancelled: this.listTickets({ status: 'cancelled' }).length };
  }

  /** Event-sourced top-view projection at an inclusive seq (default: latest). */
  sceneAt(seq = null) {
    return projectScene(this.#events, seq, { passLimitMc: this.#passLimitMc });
  }

  sceneHashAt(seq = null) {
    return sceneHash(this.sceneAt(seq));
  }

  /** Slice the immutable event log with Array#slice semantics. */
  replay(from = 0, to = this.#events.length) {
    return this.#events.slice(from, to);
  }

  /** Per-route ordered event signatures for cut/mix equivalence checks. */
  signaturesByRoute() {
    const byRoute = { L: [], R: [] };
    for (const event of this.#events) {
      const bucket = byRoute[event.route];
      if (bucket) bucket.push(signatureOf(event));
    }
    return byRoute;
  }

  reset() {
    this.#events = [];
    this.#tickets = new Map();
    this.#rows = [];
    this.#routeSeq = new Map();
    this.#errors = [];
    this.#mux = new RouteMux(['L', 'R']);
  }

  #ingestRecords(records) {
    const events = [];
    const errors = [];
    for (const { route, text } of records) {
      try {
        const message = parseRecord(text, { route });
        const event = this.applyMessage(message);
        events.push(event);
      } catch (error) {
        const item = { route, raw: text, name: error?.name ?? 'Error', message: error?.message ?? String(error) };
        this.#errors.push(item);
        errors.push(item);
      }
    }
    return { records: records.length, events, errors };
  }

  #append(event) {
    reduceEvent(this.#tickets, this.#rows, event, { passLimitMc: this.#passLimitMc });
    this.#events.push(event);
    for (const fn of this.#listeners) {
      try {
        fn(event, this);
      } catch {
        // A listener must not break ingestion.
      }
    }
    return event;
  }
}

function normalizeSideLoose(side) {
  try {
    return markKey(side, '').split(':')[0];
  } catch {
    return String(side);
  }
}

function snapshotTicket(ticket) {
  return {
    key: ticket.key,
    side: ticket.side,
    markId: ticket.markId,
    actor: ticket.actor,
    color: ticket.color,
    status: ticket.status,
    plan: { ...ticket.plan },
    measurement: ticket.measurement ? { ...ticket.measurement } : null,
    cueSeq: ticket.cueSeq,
    reviseCount: ticket.reviseCount,
    reviseSeq: ticket.reviseSeq,
    cancelSeq: ticket.cancelSeq,
  };
}

function signatureOf(event) {
  return messageSignature(event);
}

/** Build a frozen protocol message from structured HTTP/UI fields. */
export function buildMessage(kind, fields = {}) {
  const sideToken = fields.side ?? fields.route ?? null;
  const side = sideToken === null || sideToken === undefined ? null : normalizeSideValue(sideToken);
  const markId = String(fields.markId ?? fields.id ?? '').trim();
  if (!markId) throw new TypeError('markId is required');

  const base = Object.freeze({
    kind,
    route: side,
    side,
    markId,
    raw: '',
  });

  if (kind === 'cancel') return base;

  const xMilli = coordToMilli(fields.x);
  const yMilli = coordToMilli(fields.y);

  if (kind === 'measure') {
    if (xMilli === null || yMilli === null) throw new TypeError('measure requires x and y');
    return Object.freeze({ ...base, xText: String(fields.x), yText: String(fields.y), xMilli, yMilli });
  }

  if (kind === 'revise') {
    if (xMilli === null || yMilli === null) throw new TypeError('revise requires x and y');
    const color = normalizeColor(fields.color);
    return Object.freeze({
      ...base,
      actor: fields.actor ?? null,
      color,
      colorCss: color ? colorCssValue(color) : null,
      xText: String(fields.x),
      yText: String(fields.y),
      xMilli,
      yMilli,
    });
  }

  const actor = String(fields.actor ?? '').trim();
  if (!actor) throw new TypeError('cue requires actor');
  if (xMilli === null || yMilli === null) throw new TypeError('cue requires x and y');
  const color = normalizeColor(fields.color);
  return Object.freeze({
    ...base,
    actor,
    color,
    colorCss: color ? colorCssValue(color) : null,
    xText: String(fields.x),
    yText: String(fields.y),
    xMilli,
    yMilli,
  });
}

function coordToMilli(value) {
  if (value === undefined || value === null || value === '') return null;
  return parseCoordinate(String(value));
}

