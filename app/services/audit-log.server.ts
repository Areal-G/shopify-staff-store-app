// The audit log page: filters read from the address, events grouped by day, and which balance changes can
// still be undone from the log.

import type { AuditEvent, Shop } from '@prisma/client';
import prisma from '../db.server';
import { eventKind, eventLook } from '../lib/audit-events';
import { actorLabel, dayHeading, time } from '../lib/format';
import { canUndo, currentWindow } from './allowances.server';
import { auditFilters, readAuditQuery } from '../lib/audit-query';
import { auditActors, listAuditEvents } from './audit.server';

/** The ledger entry a top-up or take-back event points at, when the event recorded one. */
function entryIdOf(event: AuditEvent): string | null {
  if (event.action !== 'employee.topped_up' && event.action !== 'employee.adjusted') return null;
  const detail = event.detail;
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;
  const id = detail.entryId;
  return typeof id === 'string' ? id : null;
}

/** For each event that can be undone from the log, the ledger entry to undo. */
async function undoableEntries(shop: Shop, events: readonly AuditEvent[]): Promise<Map<string, string>> {
  const byEvent = new Map(
    events.flatMap((event) => {
      const id = entryIdOf(event);
      return id ? [[event.id, id] as const] : [];
    }),
  );
  if (byEvent.size === 0) return byEvent;
  const ids = [...byEvent.values()];
  const [entries, undos] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { shopDomain: shop.domain, id: { in: ids } },
      include: { employee: { include: { group: true } } },
    }),
    prisma.ledgerEntry.findMany({
      where: { shopDomain: shop.domain, reversesId: { in: ids } },
      select: { reversesId: true },
    }),
  ]);
  const undone = new Set(undos.flatMap((undo) => (undo.reversesId ? [undo.reversesId] : [])));
  const open = new Set(
    entries
      .filter((entry) => {
        const group = entry.employee.group;
        return group !== null && canUndo(entry, undone, currentWindow(shop, group).key, entry.id);
      })
      .map((entry) => entry.id),
  );
  return new Map([...byEvent].filter(([, entryId]) => open.has(entryId)));
}

function storeCreditChip(event: AuditEvent): { tone: 'ok' | 'warn'; text: string } | null {
  if (event.action !== 'group.store_credit_issued') return null;
  const detail = event.detail;
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;
  const failed = typeof detail.failed === 'number' ? detail.failed : 0;
  return failed > 0
    ? { tone: 'warn', text: `${String(failed)} to check` }
    : { tone: 'ok', text: 'Confirmed by your store' };
}

/** Checkout stops link to the preview with the same shopper, so the cart can be tried again. */
function previewLink(event: AuditEvent): { to: string; label: string } | null {
  if (event.action !== 'checkout.stopped' || event.subjectType !== 'employee' || !event.subjectId) return null;
  return { to: `/app/preview?who=${event.subjectId}`, label: 'Open in preview' };
}

export async function auditLogView(shop: Shop, params: URLSearchParams, now = new Date()) {
  const query = readAuditQuery(params);
  const before = params.get('before');
  const [{ events, nextCursor }, actors] = await Promise.all([
    listAuditEvents(shop.domain, { ...auditFilters(query), before }),
    auditActors(shop.domain),
  ]);
  const undo = await undoableEntries(shop, events);

  const days: { heading: string; events: ReturnType<typeof eventRow>[] }[] = [];
  function eventRow(event: AuditEvent) {
    return {
      id: event.id,
      summary: event.summary,
      who: actorLabel(event.actor),
      time: time(event.createdAt, shop.timezone),
      ...eventLook(eventKind(event.action)),
      link: previewLink(event),
      chip: storeCreditChip(event),
      undoEntryId: undo.get(event.id) ?? null,
    };
  }
  for (const event of events) {
    const heading = dayHeading(event.createdAt, shop.timezone, now);
    const last = days[days.length - 1];
    if (last?.heading === heading) last.events.push(eventRow(event));
    else days.push({ heading, events: [eventRow(event)] });
  }

  return {
    query,
    paged: Boolean(before),
    nextCursor,
    // Store events share one label; the "From your store" tab already picks them out.
    actors: actors
      .filter((actor) => !actor.startsWith('webhook:'))
      .map((actor) => ({ value: actor, label: actorLabel(actor) })),
    days,
  };
}

export type AuditLogView = Awaited<ReturnType<typeof auditLogView>>;
