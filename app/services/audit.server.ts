// The audit log: who changed what, written in the same transaction as the change itself.

import type { Prisma } from '@prisma/client';
import prisma from '../db.server';

type Db = Prisma.TransactionClient | typeof prisma;

export interface AuditInput {
  actor: string;
  action: string;
  subjectType: 'shop' | 'group' | 'rule' | 'employee' | 'order' | 'privacy' | 'import' | 'checkout';
  subjectId?: string | null;
  summary: string;
  detail?: Prisma.InputJsonValue;
}

export async function audit(db: Db, shopDomain: string, input: AuditInput): Promise<void> {
  await db.auditEvent.create({
    data: {
      shopDomain,
      actor: input.actor,
      action: input.action,
      subjectType: input.subjectType,
      subjectId: input.subjectId ?? null,
      summary: input.summary.slice(0, 500),
      detail: input.detail,
    },
  });
}

export const AUDIT_PAGE_SIZE = 50;

export const AUDIT_CATEGORIES = ['balances', 'setup', 'imports', 'store'] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/** Which events each filter tab shows. */
export function categoryWhere(category: AuditCategory): Prisma.AuditEventWhereInput {
  switch (category) {
    case 'balances':
      return {
        action: {
          in: [
            'employee.topped_up',
            'employee.adjusted',
            'employee.entry_undone',
            'group.store_credit_issued',
            'store_credit.resolved',
          ],
        },
      };
    case 'setup':
      return {
        OR: [
          { action: { startsWith: 'group.' }, NOT: { action: 'group.store_credit_issued' } },
          { action: { startsWith: 'rule.' } },
          { action: { startsWith: 'checkout_rules.' } },
          { action: { startsWith: 'settings.' } },
        ],
      };
    case 'imports':
      return { action: { startsWith: 'employees.import' } };
    case 'store':
      return { OR: [{ actor: { startsWith: 'webhook:' } }, { actor: 'checkout' }] };
  }
}

export interface AuditFilters {
  subjectType?: string | null;
  subjectId?: string | null;
  category?: AuditCategory | null;
  actor?: string | null;
  /** Only events from the last N days. */
  sinceDays?: number | null;
  before?: string | null;
}

function auditWhere(shopDomain: string, options: AuditFilters, now = new Date()): Prisma.AuditEventWhereInput {
  return {
    shopDomain,
    ...(options.subjectType ? { subjectType: options.subjectType } : {}),
    ...(options.subjectId ? { subjectId: options.subjectId } : {}),
    ...(options.actor ? { actor: options.actor } : {}),
    ...(options.sinceDays ? { createdAt: { gte: new Date(now.getTime() - options.sinceDays * 86_400_000) } } : {}),
    ...(options.category ? categoryWhere(options.category) : {}),
  };
}

export async function listAuditEvents(shopDomain: string, options: AuditFilters = {}) {
  const events = await prisma.auditEvent.findMany({
    where: auditWhere(shopDomain, options),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: AUDIT_PAGE_SIZE + 1,
    ...(options.before ? { cursor: { id: options.before }, skip: 1 } : {}),
  });
  const hasMore = events.length > AUDIT_PAGE_SIZE;
  const page = events.slice(0, AUDIT_PAGE_SIZE);
  return { events: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null };
}

/** Everyone who appears in the log, for the "who" filter. */
export async function auditActors(shopDomain: string): Promise<string[]> {
  const rows = await prisma.auditEvent.findMany({
    where: { shopDomain },
    distinct: ['actor'],
    select: { actor: true },
    take: 50,
  });
  return rows.map((row) => row.actor).sort();
}

/** Every matching event (up to 20,000) for the CSV export. */
export async function auditEventsForExport(shopDomain: string, options: AuditFilters = {}) {
  return prisma.auditEvent.findMany({
    where: auditWhere(shopDomain, { ...options, before: null }),
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 20_000,
  });
}
