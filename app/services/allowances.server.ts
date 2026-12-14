// Balances, top-ups, store credit and the allowance snapshot each customer carries for the Function.

import { Prisma, type Employee, type Group, type LedgerKind, type Shop } from '@prisma/client';
import prisma from '../db.server';
import { ALLOWANCE_KEY, METAFIELD_NAMESPACE, type AllowanceSnapshot } from '../../shared/function-config';
import { formatMinorPlain } from '../../shared/money';
import { checkManualAmount, storeCreditToIssue, summarizeAllowance, type AllowanceSummary } from '../lib/allowance';
import { periodWindowAt, type PeriodWindow } from '../lib/time-zones';
import { AdminApiError, type AdminClient } from './admin-client.server';
import { creditStoreCredit, debitStoreCredit, setJsonMetafields } from './admin-operations.server';
import { audit } from './audit.server';
import { personName, plural } from '../lib/format';
import { CANCEL_PREFIX } from '../lib/ledger-keys';

export function currentWindow(
  shop: Pick<Shop, 'timezone' | 'quarterStartMonth'>,
  group: Pick<Group, 'period'>,
  now = new Date(),
): PeriodWindow {
  return periodWindowAt(now, shop.timezone, group.period, shop.quarterStartMonth);
}

/** When store credit for a period expires: at the reset, or never for an allowance that never resets. */
export function creditExpiry(window: PeriodWindow): Date | null {
  return window.period === 'NEVER' ? null : window.end;
}

export interface EmployeeBalance {
  periodKey: string;
  window: PeriodWindow;
  summary: AllowanceSummary;
  /** Orders placed in the period and not cancelled (for the orders-per-period limit). */
  orders: number;
}

/** Current-period balances for many employees with one query. */
export async function balancesFor(
  shop: Shop,
  employees: readonly (Pick<Employee, 'id'> & { group: Group | null })[],
  now = new Date(),
): Promise<Map<string, EmployeeBalance>> {
  const windows = new Map<string, PeriodWindow>();
  for (const employee of employees) {
    if (employee.group) windows.set(employee.id, currentWindow(shop, employee.group, now));
  }
  if (windows.size === 0) return new Map();

  const where = {
    shopDomain: shop.domain,
    employeeId: { in: [...windows.keys()] },
    periodKey: { in: [...new Set([...windows.values()].map((window) => window.key))] },
  };
  const [rows, cancellations] = await Promise.all([
    prisma.ledgerEntry.groupBy({
      by: ['employeeId', 'periodKey', 'kind', 'storeCreditStatus'],
      where,
      _sum: { amountCents: true },
      _count: { _all: true },
    }),
    // A cancelled order no longer counts as an order; a partly refunded one still does.
    prisma.ledgerEntry.groupBy({
      by: ['employeeId', 'periodKey'],
      where: { ...where, kind: 'REFUND', idempotencyKey: { startsWith: CANCEL_PREFIX } },
      _count: { _all: true },
    }),
  ]);

  const balances = new Map<string, EmployeeBalance>();
  for (const employee of employees) {
    const window = windows.get(employee.id);
    if (!window || !employee.group) continue;
    const mine = rows.filter((row) => row.employeeId === employee.id && row.periodKey === window.key);
    const entries = mine.map((row) => ({
      kind: row.kind,
      amountCents: row._sum.amountCents ?? 0,
      storeCreditStatus: row.storeCreditStatus,
    }));
    const count = (kind: LedgerKind) =>
      mine.filter((row) => row.kind === kind).reduce((sum, row) => sum + row._count._all, 0);
    balances.set(employee.id, {
      periodKey: window.key,
      window,
      summary: summarizeAllowance(employee.group.allowanceCents, entries, { countRefunds: shop.countRefunds }),
      orders: Math.max(
        0,
        count('SPEND') -
          (cancellations.find((row) => row.employeeId === employee.id && row.periodKey === window.key)?._count._all ??
            0),
      ),
    });
  }
  return balances;
}

export async function balanceFor(shop: Shop, employee: Employee & { group: Group | null }, now = new Date()) {
  return (await balancesFor(shop, [employee], now)).get(employee.id) ?? null;
}

/** The balance as checkout reads it from the customer's metafield. */
export function allowanceSnapshot(
  shop: Pick<Shop, 'currency'>,
  group: Pick<Group, 'customerTag' | 'period'>,
  balance: EmployeeBalance,
): AllowanceSnapshot {
  return {
    v: 1,
    groupTag: group.customerTag,
    period: group.period,
    periodKey: balance.periodKey,
    remainingCents: balance.summary.remainingCents,
    currency: shop.currency,
    orders: balance.orders,
  };
}

async function snapshotsFor(shop: Shop, where: Prisma.EmployeeWhereInput, now: Date) {
  const employees = await prisma.employee.findMany({
    where: {
      shopDomain: shop.domain,
      status: 'ACTIVE',
      customerId: { not: null },
      OR: [{ group: { allowanceCents: { not: null } } }, { group: { maxOrdersPerPeriod: { not: null } } }],
      ...where,
    },
    include: { group: true },
  });
  const balances = await balancesFor(shop, employees, now);
  const snapshots = new Map<string, AllowanceSnapshot>();
  for (const employee of employees) {
    const balance = balances.get(employee.id);
    if (!balance || !employee.group || !employee.customerId) continue;
    snapshots.set(employee.customerId, allowanceSnapshot(shop, employee.group, balance));
  }
  return snapshots;
}

/**
 * Writes each employee's current-period snapshot to their customer record, where the checkout Function
 * reads it. Only employees with a customer, an active status and a group with an allowance get one.
 *
 * Two orders close together push in parallel, and the older balance can land last. So after writing, the
 * balances are read again and any that moved are written again: the last push to finish always checks the
 * latest ledger, so Shopify ends up with the latest balance.
 */
export async function pushAllowanceSnapshots(
  shop: Shop,
  admin: AdminClient,
  where: Prisma.EmployeeWhereInput = {},
  now = new Date(),
): Promise<number> {
  let pending = await snapshotsFor(shop, where, now);
  const written = new Set<string>();
  for (let round = 0; round < 3 && pending.size > 0; round++) {
    await setJsonMetafields(
      admin,
      [...pending].map(([ownerId, snapshot]) => ({
        ownerId,
        namespace: METAFIELD_NAMESPACE,
        key: ALLOWANCE_KEY,
        value: snapshot,
      })),
    );
    for (const ownerId of pending.keys()) written.add(ownerId);
    const sent = pending;
    const latest = await snapshotsFor(shop, { ...where, customerId: { in: [...sent.keys()] } }, now);
    pending = new Map(
      [...latest].filter(([ownerId, snapshot]) => JSON.stringify(snapshot) !== JSON.stringify(sent.get(ownerId))),
    );
  }
  return written.size;
}

/**
 * Same as pushAllowanceSnapshots, but a failure is logged and flagged on the overview (Sync now sends every
 * balance again) instead of failing the request that changed the data.
 */
export async function pushSnapshotsQuietly(shop: Shop, admin: AdminClient | null, where: Prisma.EmployeeWhereInput) {
  if (!admin) return;
  try {
    await pushAllowanceSnapshots(shop, admin, where);
  } catch (error) {
    console.error('[allowance] could not update the checkout snapshot', error);
    await prisma.shop.update({ where: { domain: shop.domain }, data: { snapshotsFailedAt: new Date() } });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

async function runStoreCredit(
  entryId: string,
  call: () => Promise<{ accountId: string }>,
): Promise<{ status: 'ISSUED' | 'FAILED' | 'UNKNOWN'; message?: string }> {
  // Only a PENDING entry is settled here: if a person already settled it by hand, their answer stands and
  // the difference is logged for them to look at.
  const settle = async (storeCreditStatus: 'ISSUED' | 'FAILED' | 'UNKNOWN', accountId?: string) => {
    const updated = await prisma.ledgerEntry.updateMany({
      where: { id: entryId, storeCreditStatus: 'PENDING' },
      data: { storeCreditStatus, storeCreditAccountId: accountId },
    });
    if (updated.count === 0) {
      console.warn(`[store-credit] entry ${entryId} was settled by hand before Shopify answered ${storeCreditStatus}`);
    }
  };
  try {
    const result = await call();
    await settle('ISSUED', result.accountId);
    return { status: 'ISSUED' };
  } catch (error) {
    const unknown = error instanceof AdminApiError ? error.outcomeUnknown : true;
    const status = unknown ? 'UNKNOWN' : 'FAILED';
    await settle(status);
    return { status, message: error instanceof Error ? error.message : String(error) };
  }
}

/** A PENDING entry younger than this may still be waiting for Shopify (throttling retries), so it is left alone. */
export const PENDING_SETTLE_AFTER_MS = 10 * 60 * 1000;

/** Store credit entries a person needs to settle: no answer from Shopify, or stuck before asking. */
export function needsSettling(entry: { storeCreditStatus: string | null; createdAt: Date }, now = new Date()) {
  return (
    entry.storeCreditStatus === 'UNKNOWN' ||
    (entry.storeCreditStatus === 'PENDING' && now.getTime() - entry.createdAt.getTime() > PENDING_SETTLE_AFTER_MS)
  );
}

export type ManualEntryResult =
  | { ok: true; duplicate: boolean; storeCredit?: 'ISSUED' | 'FAILED' | 'UNKNOWN'; message?: string }
  | { ok: false; message: string };

/**
 * A top-up (positive) or an adjustment (either sign) for the current period. In a store credit group the
 * same amount is credited or debited in Shopify. The idempotency key comes from the form, so a double
 * submit records one entry.
 */
export async function addManualEntry(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  input: {
    employeeId: string;
    kind: 'TOP_UP' | 'ADJUSTMENT';
    amountCents: number | null;
    note: string;
    idempotencyKey: string;
  },
  now = new Date(),
): Promise<ManualEntryResult> {
  const check = checkManualAmount(input.amountCents, input.kind);
  if (!check.ok) return check;
  const employee = await prisma.employee.findFirst({
    where: { id: input.employeeId, shopDomain: shop.domain },
    include: { group: true },
  });
  if (!employee?.group) return { ok: false, message: 'This employee is not in a group' };
  if (employee.status !== 'ACTIVE') return { ok: false, message: 'This employee has no access at the moment' };
  if (employee.group.allowanceCents === null)
    return { ok: false, message: `${employee.group.name} has no allowance to top up` };

  const useStoreCredit = employee.group.issueStoreCredit && employee.customerId !== null;
  const group = employee.group;
  const window = currentWindow(shop, group, now);
  let entryId: string;
  try {
    entryId = await prisma.$transaction(async (tx) => {
      const entry = await tx.ledgerEntry.create({
        data: {
          shopDomain: shop.domain,
          employeeId: employee.id,
          periodKey: window.key,
          kind: input.kind,
          amountCents: check.cents,
          currency: shop.currency,
          note: input.note.trim().slice(0, 300) || null,
          actor,
          idempotencyKey: `manual:${input.idempotencyKey}`,
          storeCreditStatus: useStoreCredit ? 'PENDING' : null,
        },
      });
      const amount = formatMinorPlain(Math.abs(check.cents), shop.currency);
      const reason = entry.note ? `: "${entry.note}"` : '';
      await audit(tx, shop.domain, {
        actor,
        action: input.kind === 'TOP_UP' ? 'employee.topped_up' : 'employee.adjusted',
        subjectType: 'employee',
        subjectId: employee.id,
        summary:
          check.cents >= 0
            ? `Topped up ${personName(employee)} by ${amount}${reason}`
            : `Took back ${amount} from ${personName(employee)}${reason}`,
        detail: {
          entryId: entry.id,
          amountCents: check.cents,
          periodKey: window.key,
          note: entry.note,
          storeCredit: useStoreCredit,
        },
      });
      return entry.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: true, duplicate: true };
    throw error;
  }

  let storeCredit: ManualEntryResult = { ok: true, duplicate: false };
  if (useStoreCredit && employee.customerId) {
    const customerId = employee.customerId;
    const outcome = await runStoreCredit(entryId, () =>
      check.cents > 0
        ? creditStoreCredit(admin, customerId, check.cents, shop.currency, creditExpiry(window))
        : debitStoreCredit(admin, customerId, -check.cents, shop.currency),
    );
    storeCredit = { ok: true, duplicate: false, storeCredit: outcome.status, message: outcome.message };
  }
  await pushSnapshotsQuietly(shop, admin, { id: employee.id });
  return storeCredit;
}

/** Whether a top-up or adjustment can still be undone: in the current period, not undone, not failed. */
export function canUndo(
  entry: { kind: LedgerKind; reversesId: string | null; storeCreditStatus: string | null; periodKey: string },
  undoneIds: ReadonlySet<string>,
  currentKey: string | null,
  id: string,
): boolean {
  return (
    (entry.kind === 'TOP_UP' || entry.kind === 'ADJUSTMENT') &&
    entry.reversesId === null &&
    entry.storeCreditStatus !== 'FAILED' &&
    !undoneIds.has(id) &&
    entry.periodKey === currentKey
  );
}

/**
 * Undoes a top-up or adjustment with an opposite adjustment in the same period (the ledger stays
 * append-only). In a store credit group the credit moves back too. Safe to repeat: one undo per entry.
 */
export async function undoManualEntry(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  entryId: string,
  now = new Date(),
): Promise<ManualEntryResult> {
  const entry = await prisma.ledgerEntry.findFirst({
    where: { id: entryId, shopDomain: shop.domain },
    include: { employee: { include: { group: true } } },
  });
  if (!entry || (entry.kind !== 'TOP_UP' && entry.kind !== 'ADJUSTMENT') || entry.reversesId !== null) {
    return { ok: false, message: 'Only top-ups and adjustments can be undone' };
  }
  if (entry.storeCreditStatus === 'FAILED') return { ok: false, message: 'This one never happened in Shopify' };
  const group = entry.employee.group;
  if (!group || currentWindow(shop, group, now).key !== entry.periodKey) {
    return { ok: false, message: 'The period it was in has ended, so it stays' };
  }
  const useStoreCredit = entry.storeCreditStatus !== null && entry.employee.customerId !== null;
  const amount = -entry.amountCents;
  let undoId: string;
  try {
    undoId = await prisma.$transaction(async (tx) => {
      const undo = await tx.ledgerEntry.create({
        data: {
          shopDomain: shop.domain,
          employeeId: entry.employeeId,
          periodKey: entry.periodKey,
          kind: 'ADJUSTMENT',
          amountCents: amount,
          currency: entry.currency,
          note: `Undo: ${entry.note ?? (entry.kind === 'TOP_UP' ? 'top-up' : 'adjustment')}`.slice(0, 300),
          actor,
          reversesId: entry.id,
          idempotencyKey: `undo:${entry.id}`,
          storeCreditStatus: useStoreCredit ? 'PENDING' : null,
        },
      });
      const what = entry.kind === 'TOP_UP' ? 'top-up' : 'adjustment';
      await audit(tx, shop.domain, {
        actor,
        action: 'employee.entry_undone',
        subjectType: 'employee',
        subjectId: entry.employeeId,
        summary: `Undid the ${formatMinorPlain(Math.abs(entry.amountCents), shop.currency)} ${what} for ${personName(entry.employee)}`,
        detail: { entryId: entry.id, amountCents: amount },
      });
      return undo.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: true, duplicate: true };
    throw error;
  }
  let result: ManualEntryResult = { ok: true, duplicate: false };
  const customerId = entry.employee.customerId;
  if (useStoreCredit && customerId) {
    const window = currentWindow(shop, group, now);
    const outcome = await runStoreCredit(undoId, () =>
      amount > 0
        ? creditStoreCredit(admin, customerId, amount, shop.currency, creditExpiry(window))
        : debitStoreCredit(admin, customerId, -amount, shop.currency),
    );
    result = { ok: true, duplicate: false, storeCredit: outcome.status, message: outcome.message };
  }
  await pushSnapshotsQuietly(shop, admin, { id: entry.employeeId });
  return result;
}

export interface IssueResult {
  issued: number;
  skipped: number;
  failed: { employeeId: string; email: string | null; status: 'FAILED' | 'UNKNOWN'; message?: string }[];
  totalCents: number;
}

/**
 * Issues the current period's allowance as store credit to everyone in a store credit group who has not had
 * it yet, expiring when the period ends. Safe to run again: each employee's entry for the period and
 * amount is unique, and a raise mid-period issues only the difference.
 */
export async function issueGroupStoreCredit(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  groupId: string,
  now = new Date(),
): Promise<IssueResult> {
  const group = await prisma.group.findFirst({ where: { id: groupId, shopDomain: shop.domain } });
  if (!group?.issueStoreCredit || group.allowanceCents === null) {
    return { issued: 0, skipped: 0, failed: [], totalCents: 0 };
  }
  const employees = await prisma.employee.findMany({
    where: { shopDomain: shop.domain, groupId, status: 'ACTIVE' },
    include: { group: true },
    orderBy: { email: 'asc' },
  });
  const balances = await balancesFor(shop, employees, now);
  const result: IssueResult = { issued: 0, skipped: 0, failed: [], totalCents: 0 };
  const issuedTo: { cents: number }[] = [];

  for (const employee of employees) {
    const balance = balances.get(employee.id);
    const amount = balance ? storeCreditToIssue(balance.summary) : 0;
    if (!balance || !employee.customerId || amount <= 0) {
      result.skipped++;
      continue;
    }
    const customerId = employee.customerId;
    const failedBefore = await prisma.ledgerEntry.count({
      where: {
        employeeId: employee.id,
        periodKey: balance.periodKey,
        kind: 'CREDIT_ISSUED',
        storeCreditStatus: 'FAILED',
      },
    });
    let entryId: string;
    try {
      const entry = await prisma.ledgerEntry.create({
        data: {
          shopDomain: shop.domain,
          employeeId: employee.id,
          periodKey: balance.periodKey,
          kind: 'CREDIT_ISSUED',
          amountCents: amount,
          currency: shop.currency,
          actor,
          // Unique per amount already issued and per earlier failed attempt, so two runs at once issue once
          // but a retry after a confirmed failure is allowed.
          idempotencyKey: `credit:${employee.id}:${balance.periodKey}:${String(balance.summary.creditIssuedCents)}:${String(failedBefore)}`,
          storeCreditStatus: 'PENDING',
        },
      });
      entryId = entry.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        result.skipped++;
        continue;
      }
      throw error;
    }
    const outcome = await runStoreCredit(entryId, () =>
      creditStoreCredit(admin, customerId, amount, shop.currency, creditExpiry(balance.window)),
    );
    if (outcome.status === 'ISSUED') {
      result.issued++;
      result.totalCents += amount;
      issuedTo.push({ cents: amount });
    } else {
      result.failed.push({
        employeeId: employee.id,
        email: employee.email,
        status: outcome.status,
        message: outcome.message,
      });
    }
  }

  await audit(prisma, shop.domain, {
    actor,
    action: 'group.store_credit_issued',
    subjectType: 'group',
    subjectId: group.id,
    summary:
      issuedSummary(issuedTo, group.name, shop.currency) +
      (result.failed.length
        ? `; ${String(result.failed.length)} ${result.failed.length === 1 ? 'needs' : 'need'} attention`
        : ''),
    detail: {
      issued: result.issued,
      skipped: result.skipped,
      failed: result.failed.length,
      totalCents: result.totalCents,
    },
  });
  return result;
}

/**
 * "Issued $2,000.00 store credit to 2 people in Managers". Group-level lines never name people: they are
 * not filed under anyone, so a customer's erasure request could not find them.
 */
function issuedSummary(issued: { cents: number }[], groupName: string, currency: string): string {
  if (issued.length === 0) return `Issued no store credit to ${groupName}`;
  const total = issued.reduce((sum, item) => sum + item.cents, 0);
  return `Issued ${formatMinorPlain(total, currency)} store credit to ${plural(issued.length, 'person', 'people')} in ${groupName}`;
}

/** After checking Shopify by hand, a person settles an entry whose store credit outcome was unknown. */
export async function resolveUnknownStoreCredit(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  entryId: string,
  outcome: 'ISSUED' | 'FAILED',
  now = new Date(),
): Promise<boolean> {
  const entry = await prisma.ledgerEntry.findFirst({
    where: { id: entryId, shopDomain: shop.domain, storeCreditStatus: { in: ['UNKNOWN', 'PENDING'] } },
  });
  if (!entry || !needsSettling(entry, now)) return false;
  const settled = await prisma.$transaction(async (tx) => {
    // Conditional, so two people pressing at once (or a late answer from Shopify) settle it once.
    const updated = await tx.ledgerEntry.updateMany({
      where: { id: entry.id, storeCreditStatus: entry.storeCreditStatus },
      data: { storeCreditStatus: outcome },
    });
    if (updated.count === 0) return false;
    await audit(tx, shop.domain, {
      actor,
      action: 'store_credit.resolved',
      subjectType: 'employee',
      subjectId: entry.employeeId,
      summary: `Marked a ${formatMinorPlain(entry.amountCents, shop.currency)} store credit entry as ${outcome === 'ISSUED' ? 'issued' : 'not issued'}`,
    });
    return true;
  });
  // A failed top-up no longer counts, so the balance at checkout changes.
  if (settled) await pushSnapshotsQuietly(shop, admin, { id: entry.employeeId });
  return settled;
}

export const LEDGER_KIND_LABEL: Record<LedgerKind, string> = {
  CREDIT_ISSUED: 'Store credit issued',
  TOP_UP: 'Top-up',
  SPEND: 'Order',
  REFUND: 'Order cancelled',
  ADJUSTMENT: 'Adjustment',
};
