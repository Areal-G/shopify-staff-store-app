// The Employees page: who is in which tab (low balance, no store account, removed), sorting by what is left,
// eight to a page, and the bulk actions (top up, move to another group, remove access).

import type { Shop } from '@prisma/client';
import prisma from '../db.server';
import { balanceTotal, isLowBalance } from '../lib/allowance';
import { personName, plural } from '../lib/format';
import type { AdminClient } from './admin-client.server';
import { AdminApiError } from './admin-client.server';
import { addTags, removeTags } from './admin-operations.server';
import { addManualEntry, balancesFor, pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';
import { removeAccess } from './employees.server';
import { reassignEmployees, tagsForGroup } from './membership.server';

import { DIRECTORY_PAGE_SIZE, type DirectorySort, type DirectoryTab } from '../lib/directory';

/** Someone who joined their group this week and has not ordered yet is "New". */
const NEW_FOR_MS = 7 * 86_400_000;

export type DirectoryFlag = 'low' | 'new' | 'noaccount' | 'removed' | 'ok';

export interface DirectoryRow {
  id: string;
  name: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  groupName: string | null;
  groupId: string | null;
  leftCents: number | null;
  totalCents: number | null;
  storeCredit: boolean;
  lastOrderAt: Date | null;
  flag: DirectoryFlag;
}

export async function employeeDirectory(
  shop: Shop,
  options: {
    tab?: DirectoryTab;
    search?: string | null;
    groupId?: string | null;
    sort?: DirectorySort;
    page?: number;
    /** Every matching row (the CSV export), not one page. */
    all?: boolean;
  } = {},
  now = new Date(),
) {
  const search = options.search?.trim().toLowerCase() ?? '';
  const employees = await prisma.employee.findMany({
    where: { shopDomain: shop.domain, status: { not: 'REDACTED' } },
    include: { group: true },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { email: 'asc' }],
  });
  const active = employees.filter((employee) => employee.status === 'ACTIVE');
  const [balances, lastOrders] = await Promise.all([
    balancesFor(shop, active, now),
    prisma.ledgerEntry.groupBy({
      by: ['employeeId'],
      where: { shopDomain: shop.domain, kind: 'SPEND' },
      _max: { createdAt: true },
    }),
  ]);
  const lastOrder = new Map(lastOrders.map((row) => [row.employeeId, row._max.createdAt]));

  const rows: DirectoryRow[] = employees.map((employee) => {
    const balance = balances.get(employee.id);
    const summary = balance?.summary;
    const total = summary ? balanceTotal(summary) : null;
    const ordered = lastOrder.get(employee.id) ?? null;
    let flag: DirectoryFlag = 'ok';
    if (employee.status !== 'ACTIVE') flag = 'removed';
    else if (employee.customerId === null) flag = 'noaccount';
    else if (summary && employee.group && !employee.group.issueStoreCredit && isLowBalance(summary)) flag = 'low';
    else if (!ordered && employee.joinedGroupAt && now.getTime() - employee.joinedGroupAt.getTime() < NEW_FOR_MS)
      flag = 'new';
    return {
      id: employee.id,
      name: personName(employee),
      email: employee.email,
      firstName: employee.firstName,
      lastName: employee.lastName,
      groupName: employee.group?.name ?? null,
      groupId: employee.groupId,
      leftCents: employee.status === 'ACTIVE' ? (summary?.remainingCents ?? null) : null,
      totalCents: employee.status === 'ACTIVE' ? total : null,
      storeCredit: employee.group?.issueStoreCredit ?? false,
      lastOrderAt: ordered,
      flag,
    };
  });

  const counts = {
    all: rows.filter((row) => row.flag !== 'removed').length,
    low: rows.filter((row) => row.flag === 'low').length,
    noaccount: rows.filter((row) => row.flag === 'noaccount').length,
    removed: rows.filter((row) => row.flag === 'removed').length,
  };
  const groups = new Set(rows.filter((row) => row.flag !== 'removed' && row.groupId).map((row) => row.groupId)).size;

  const tab = options.tab ?? 'all';
  const sort = options.sort ?? 'least';
  const shown = rows
    .filter((row) => (tab === 'all' ? row.flag !== 'removed' : row.flag === tab))
    .filter((row) => !options.groupId || row.groupId === options.groupId)
    .filter(
      (row) => !search || row.name.toLowerCase().includes(search) || (row.email ?? '').toLowerCase().includes(search),
    )
    .sort((a, b) => {
      if (sort === 'name') return a.name.localeCompare(b.name);
      if (sort === 'recent') return (b.lastOrderAt?.getTime() ?? 0) - (a.lastOrderAt?.getTime() ?? 0);
      // Least left first; people without a cap go last.
      const left = (row: DirectoryRow) => (row.leftCents === null ? Number.MAX_SAFE_INTEGER : row.leftCents);
      return left(a) - left(b) || a.name.localeCompare(b.name);
    });

  const pages = Math.max(1, Math.ceil(shown.length / DIRECTORY_PAGE_SIZE));
  const page = Math.min(Math.max(1, options.page ?? 1), pages);
  return {
    counts,
    groups,
    total: shown.length,
    page,
    pages,
    rows: options.all ? shown : shown.slice((page - 1) * DIRECTORY_PAGE_SIZE, page * DIRECTORY_PAGE_SIZE),
  };
}

export interface BulkResult {
  done: number;
  skipped: number;
  /** People Shopify refused to change; everyone else was still done. */
  failed: string[];
}

/** Tops up everyone picked who has an allowance; the others are skipped. */
export async function bulkTopUp(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  ids: readonly string[],
  amountCents: number,
  note: string,
  key: string,
): Promise<BulkResult> {
  let done = 0;
  for (const id of ids) {
    const result = await addManualEntry(shop, admin, actor, {
      employeeId: id,
      kind: 'TOP_UP',
      amountCents,
      note,
      idempotencyKey: `${key}:${id}`.slice(0, 64),
    });
    if (result.ok) done++;
  }
  return { done, skipped: ids.length - done, failed: [] };
}

/**
 * Moves people to another group: their customer gets the new group's tag and loses every other group's tag,
 * so checkout applies the same group (see membership.server). People without a store account move here and
 * get the tag when their account is linked. One person Shopify refuses does not stop the others.
 */
export async function moveToGroup(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  ids: readonly string[],
  groupId: string,
): Promise<BulkResult> {
  const groups = await prisma.group.findMany({ where: { shopDomain: shop.domain } });
  const target = groups.find((group) => group.id === groupId);
  if (!target) return { done: 0, skipped: ids.length, failed: [] };
  const employees = await prisma.employee.findMany({
    where: { id: { in: [...ids] }, shopDomain: shop.domain, status: 'ACTIVE' },
    include: { group: true },
  });
  const moved: string[] = [];
  const failed: string[] = [];
  for (const employee of employees) {
    if (employee.groupId === target.id) continue;
    const placed = tagsForGroup(employee.tags, target, groups);
    try {
      if (employee.customerId) {
        if (placed.add.length) await addTags(admin, employee.customerId, placed.add);
        if (placed.remove.length) await removeTags(admin, employee.customerId, placed.remove);
      }
    } catch (error) {
      if (!(error instanceof AdminApiError)) throw error;
      failed.push(personName(employee));
      continue;
    }
    await prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: employee.id },
        data: { groupId: target.id, joinedGroupAt: new Date(), tags: placed.tags },
      });
      await audit(tx, shop.domain, {
        actor,
        action: 'employee.moved',
        subjectType: 'employee',
        subjectId: employee.id,
        summary: `Moved ${personName(employee)} from ${employee.group?.name ?? 'no group'} to ${target.name}`,
        detail: { from: employee.groupId, to: target.id },
      });
      // The tags decide the group at checkout; this keeps the app's record on the same rule.
      await reassignEmployees(tx, shop.domain, actor, [employee.id]);
    });
    moved.push(employee.id);
  }
  if (moved.length) await pushSnapshotsQuietly(shop, admin, { id: { in: moved } });
  return { done: moved.length, skipped: ids.length - moved.length - failed.length, failed };
}

export async function bulkRemoveAccess(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  ids: readonly string[],
): Promise<BulkResult> {
  let done = 0;
  for (const id of ids) if (await removeAccess(shop, admin, actor, id)) done++;
  return { done, skipped: ids.length - done, failed: [] };
}

export function bulkMessage(verb: string, result: BulkResult): string {
  return (
    `${verb} ${plural(result.done, 'person', 'people')}` +
    (result.skipped ? `; skipped ${String(result.skipped)} (no allowance or no access)` : '') +
    (result.failed.length ? `; Shopify refused ${result.failed.join(', ')}, so they stay where they were` : '')
  );
}
