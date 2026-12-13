// The audit log: who changed what, written in the same transaction as the change itself.

import type { Prisma } from '@prisma/client';
import prisma from '../db.server';

type Db = Prisma.TransactionClient | typeof prisma;

export interface AuditInput {
  actor: string;
  action: string;
  subjectType: 'shop' | 'group' | 'rule' | 'employee' | 'order' | 'privacy';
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

export async function listAuditEvents(
  shopDomain: string,
  options: { subjectType?: string | null; before?: string | null; subjectId?: string | null } = {},
) {
  const events = await prisma.auditEvent.findMany({
    where: {
      shopDomain,
      ...(options.subjectType ? { subjectType: options.subjectType } : {}),
      ...(options.subjectId ? { subjectId: options.subjectId } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: AUDIT_PAGE_SIZE + 1,
    ...(options.before ? { cursor: { id: options.before }, skip: 1 } : {}),
  });
  const hasMore = events.length > AUDIT_PAGE_SIZE;
  const page = events.slice(0, AUDIT_PAGE_SIZE);
  return { events: page, nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null };
}
