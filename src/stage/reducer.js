/**
 * Pure event reduction for the stage mark board.
 *
 * Events are appended in ingestion order (which for a mixed two-route feed is
 * the actual arrival order; each event also carries its per-route `routeSeq`).
 * Folding any prefix of the log reproduces the stage as it was at that moment,
 * which is what the acceptance window uses to jump back to the top-down view.
 */

import { markKey } from './protocol.js';
import { summarizeRows, verifySlip } from './verify.js';

export function createTicketState(event) {
  return {
    key: event.key ?? markKey(event.side, event.markId),
    side: event.side,
    markId: String(event.markId),
    actor: event.actor ?? null,
    color: event.color ?? null,
    plan: { xMilli: event.xMilli, yMilli: event.yMilli },
    status: 'planned',
    measurement: null,
    cueSeq: event.seq ?? null,
    reviseCount: 0,
    reviseSeq: null,
    cancelSeq: null,
  };
}

/** Apply one event to the mutable ticket map and measurement row list. */
export function reduceEvent(tickets, rows, event, { passLimitMc } = {}) {
  const key = event.key ?? markKey(event.side, event.markId);
  let ticket = tickets.get(key);

  if (event.kind === 'cue') {
    if (!ticket) {
      ticket = createTicketState(event);
      tickets.set(key, ticket);
    } else {
      ticket.side = event.side;
      ticket.markId = String(event.markId);
      ticket.actor = event.actor ?? ticket.actor;
      ticket.color = event.color ?? ticket.color;
      ticket.plan = { xMilli: event.xMilli, yMilli: event.yMilli };
      ticket.cueSeq = event.seq ?? ticket.cueSeq;
      // A fresh cue re-dispatch reopens a previously cancelled mark.
      if (ticket.status === 'cancelled') {
        ticket.status = 'planned';
        ticket.cancelSeq = null;
        ticket.measurement = null;
      } else {
        ticket.status = ticket.measurement ? 'measured' : 'planned';
      }
    }
    return ticket;
  }

  if (!ticket) {
    ticket = createTicketState({ ...event, actor: event.actor ?? null, color: event.color ?? null });
    tickets.set(key, ticket);
  }

  if (event.kind === 'revise') {
    if (Number.isInteger(event.xMilli) && Number.isInteger(event.yMilli)) {
      ticket.plan = { xMilli: event.xMilli, yMilli: event.yMilli };
    }
    if (event.color !== null && event.color !== undefined) ticket.color = event.color;
    if (event.actor) ticket.actor = event.actor;
    ticket.reviseCount += 1;
    ticket.reviseSeq = event.seq ?? ticket.reviseSeq;
    if (ticket.status !== 'cancelled') {
      ticket.status = ticket.measurement ? 'measured' : 'planned';
    }
    return ticket;
  }

  if (event.kind === 'cancel') {
    ticket.status = 'cancelled';
    ticket.cancelSeq = event.seq ?? ticket.cancelSeq;
    return ticket;
  }

  if (event.kind === 'measure') {
    const row = verifySlip({
      side: event.side,
      markId: event.markId,
      actor: ticket.actor,
      color: ticket.color,
      plan: ticket.plan,
      measured: { xMilli: event.xMilli, yMilli: event.yMilli },
      seq: event.seq ?? null,
      route: event.route ?? event.side,
      ...(passLimitMc ? { limitMc: passLimitMc } : {}),
    });
    rows.push(row);
    ticket.measurement = row;
    if (ticket.status !== 'cancelled') ticket.status = 'measured';
    return ticket;
  }

  return ticket;
}

/** Fold an event array into ticket states and verification rows. */
export function foldStageEvents(events, options = {}) {
  const tickets = new Map();
  const rows = [];
  for (const event of events) {
    reduceEvent(tickets, rows, event, options);
  }
  return { tickets, rows, summary: summarizeRows(rows) };
}
