/**
 * Top-down stage view projection and a stable render hash.
 *
 * The projection is a pure function of an event prefix, so the acceptance
 * window can scrub to "the stage as it was at that moment" and every terminal
 * applying the same event log derives the same scene hash for consistency
 * checks. Coordinates are centimetres with the origin at stage centre; +y is
 * upstage (drawn toward the top of the plan).
 */

import { MILLI_PER_CM, SIDE_LABEL } from './protocol.js';
import { foldStageEvents } from './reducer.js';

export const STAGE_GEOMETRY = Object.freeze({
  widthCm: 1600,
  depthCm: 1000,
  /** Side-wing strip widths drawn at the left/right deck edges (cm). */
  wingCm: 170,
});

export function clamp01(value) {
  return Math.min(100, Math.max(0, value));
}

/** Map milli-centimetre stage coordinates to percentage positions in the plan. */
export function cmToPercent(xMilli, yMilli, geometry = STAGE_GEOMETRY) {
  const xCm = xMilli / MILLI_PER_CM;
  const yCm = yMilli / MILLI_PER_CM;
  return {
    xCm,
    yCm,
    px: clamp01(((xCm + geometry.widthCm / 2) / geometry.widthCm) * 100),
    py: clamp01(((geometry.depthCm / 2 - yCm) / geometry.depthCm) * 100),
  };
}

function projectTicket(ticket) {
  const planPoint = cmToPercent(ticket.plan.xMilli, ticket.plan.yMilli);
  const measurement = ticket.measurement;
  const measuredPoint = measurement
    ? cmToPercent(measurement.measuredXMilli, measurement.measuredYMilli)
    : null;

  return {
    key: ticket.key,
    side: ticket.side,
    sideLabel: SIDE_LABEL[ticket.side] ?? ticket.side,
    markId: ticket.markId,
    actor: ticket.actor,
    color: ticket.color,
    status: ticket.status,
    reviseCount: ticket.reviseCount,
    cueSeq: ticket.cueSeq,
    reviseSeq: ticket.reviseSeq,
    cancelSeq: ticket.cancelSeq,
    plan: { xMilli: ticket.plan.xMilli, yMilli: ticket.plan.yMilli, ...planPoint },
    measured: measurement
      ? {
          xMilli: measurement.measuredXMilli,
          yMilli: measurement.measuredYMilli,
          ...measuredPoint,
          dxMc: measurement.dxMc,
          dyMc: measurement.dyMc,
          deviationMc: measurement.deviationMc,
          deviationText: measurement.deviationText,
          pass: measurement.pass,
          rowSeq: measurement.seq,
        }
      : null,
  };
}

function markSort(a, b) {
  if (a.side !== b.side) return a.side < b.side ? -1 : 1;
  const na = Number.parseInt(String(a.markId).replace(/\D/g, ''), 10);
  const nb = Number.parseInt(String(b.markId).replace(/\D/g, ''), 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return String(a.markId).localeCompare(String(b.markId), 'zh-Hans-CN');
}

/**
 * Project the stage after applying `events[0..upToSeq]` (inclusive).
 * With `upToSeq === null` the whole log is projected.
 */
export function projectScene(events, upToSeq = null, options = {}) {
  const total = Array.isArray(events) ? events.length : 0;
  const end = upToSeq === null || upToSeq === undefined ? total : Math.min(total, upToSeq + 1);
  const prefix = events.slice(0, end);
  const { tickets, rows, summary } = foldStageEvents(prefix, options);

  const marks = [...tickets.values()].map(projectTicket).sort(markSort);
  const cancelled = marks.filter((m) => m.status === 'cancelled').length;

  return {
    seq: end - 1,
    eventCount: prefix.length,
    geometry: STAGE_GEOMETRY,
    marks,
    rows,
    summary: { ...summary, cancelled, tickets: marks.length },
  };
}

/** FNV-1a 32-bit hex hash of a string. */
export function fnv1aHex(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `v1-${(h >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Hash the render-relevant projection. Integer coordinates and statuses only,
 * so the hash is identical in Node and browsers and across terminals.
 */
export function sceneHash(scene) {
  const payload = JSON.stringify({
    seq: scene.seq,
    marks: scene.marks.map((m) => [
      m.key,
      m.color,
      m.status,
      m.plan.xMilli,
      m.plan.yMilli,
      m.measured ? m.measured.xMilli : null,
      m.measured ? m.measured.yMilli : null,
      m.measured ? m.measured.pass : null,
    ]),
    summary: [
      scene.summary.verified,
      scene.summary.passed,
      scene.summary.failed,
      scene.summary.cancelled ?? 0,
    ],
  });
  return fnv1aHex(payload);
}
