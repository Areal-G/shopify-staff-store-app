// Employees: the list with balances, one employee's ledger, the CSV import and removing access.

import type { Shop } from '@prisma/client';
import { Prisma } from '@prisma/client';
import prisma from '../db.server';
import type { EmployeeRow } from '../lib/employee-csv';
import { AdminApiError, type AdminClient } from './admin-client.server';
import { addTags, createCustomer, fetchCustomer, findCustomerByEmail, removeTags } from './admin-operations.server';
import { balanceFor, balancesFor, pushSnapshotsQuietly } from './allowances.server';
import { queueEmail, welcomeEmail } from './email.server';
import { formatMinorPlain } from '../../shared/money';
import { PERIOD_UNIT } from '../../shared/periods';
import { netSpent } from '../lib/allowance';
import { audit } from './audit.server';
import { tagsForGroup } from './membership.server';
import { readImportChanges, unchangedSince, type ImportChange } from '../lib/import-changes';
import { personName, plural } from '../lib/format';

export const EMPLOYEE_PAGE_SIZE = 25;

export async function listEmployees(
  shop: Shop,
  options: { search?: string | null; groupId?: string | null; page?: number } = {},
) {
  const search = options.search?.trim();
  const where: Prisma.EmployeeWhereInput = {
    shopDomain: shop.domain,
    status: { not: 'REDACTED' },
    ...(options.groupId ? { groupId: options.groupId } : {}),
    ...(search
      ? {
          OR: [
            { email: { contains: search, mode: 'insensitive' } },
            { firstName: { contains: search, mode: 'insensitive' } },
            { lastName: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const page = Math.max(1, options.page ?? 1);
  const [total, employees] = await Promise.all([
    prisma.employee.count({ where }),
    prisma.employee.findMany({
      where,
      include: { group: true },
      orderBy: [{ status: 'asc' }, { lastName: 'asc' }, { email: 'asc' }],
      skip: (page - 1) * EMPLOYEE_PAGE_SIZE,
      take: EMPLOYEE_PAGE_SIZE,
    }),
  ]);
  const balances = await balancesFor(shop, employees);
  return {
    total,
    page,
    pages: Math.max(1, Math.ceil(total / EMPLOYEE_PAGE_SIZE)),
    employees: employees.map((employee) => ({ ...employee, balance: balances.get(employee.id) ?? null })),
  };
}

export async function getEmployee(shop: Shop, id: string) {
  const employee = await prisma.employee.findFirst({
    where: { id, shopDomain: shop.domain },
    include: { group: true },
  });
  if (!employee) return null;
  const [ledger, balance] = await Promise.all([
    prisma.ledgerEntry.findMany({
      where: { employeeId: employee.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    }),
    balanceFor(shop, employee),
  ]);
  return { employee, ledger, balance };
}

export interface ImportOutcome {
  created: number;
  updated: number;
  unchanged: number;
  customersCreated: number;
  customersLinked: number;
  /** Rows saved without a Shopify customer (no account, and creating them was not asked for). */
  withoutCustomer: number;
  failed: { line: number; email: string; message: string }[];
  /** The batch that can undo this import for 24 hours. */
  batchId?: string;
  emailsQueued?: number;
}

/** An import can be undone for this long. */
export const IMPORT_UNDO_MS = 24 * 60 * 60 * 1000;

/**
 * An import's saved changes hold names, emails and tags, and only Undo reads them. Once the undo window has
 * passed they are deleted, at the next import or undo (the audit log keeps the record of what happened).
 */
async function forgetOldImports(tx: Prisma.TransactionClient, shopDomain: string, now: Date): Promise<void> {
  await tx.importBatch.deleteMany({
    where: { shopDomain, createdAt: { lt: new Date(now.getTime() - IMPORT_UNDO_MS) } },
  });
}

export type ImportPlanKind = 'NEW' | 'UPDATE' | 'UNCHANGED';

export interface ImportPlanRow {
  line: number;
  kind: ImportPlanKind;
  /** The group they are in now, when it changes ("Staff" of "Staff -> Managers"). */
  fromGroup: string | null;
  note: string;
}

/**
 * What importing the rows would do, row by row, without changing anything: new people, group or name
 * changes, and rows that change nothing. New people are looked up in Shopify (by email) for the note.
 */
export async function planImport(
  shop: Shop,
  admin: AdminClient,
  rows: readonly EmployeeRow[],
  options: { createMissingCustomers: boolean; lookupLimit?: number },
): Promise<ImportPlanRow[]> {
  const existing = await prisma.employee.findMany({
    where: { shopDomain: shop.domain, email: { in: rows.map((row) => row.email) } },
    include: { group: true },
  });
  const byEmail = new Map(existing.map((employee) => [employee.email ?? '', employee]));
  const groups = new Map(
    (await prisma.group.findMany({ where: { shopDomain: shop.domain } })).map((group) => [group.id, group]),
  );
  const balances = await balancesFor(shop, existing);
  let lookups = 0;
  const plan: ImportPlanRow[] = [];
  for (const row of rows) {
    const group = groups.get(row.groupId);
    const employee = byEmail.get(row.email);
    const allowance =
      group && group.allowanceCents !== null
        ? `, ${formatMinorPlain(group.allowanceCents, shop.currency)} ${PERIOD_UNIT[group.period].replace('a ', 'this ')}`
        : '';
    if (!employee) {
      let note = `New person, tag ${group?.customerTag ?? ''}${allowance}`;
      if (lookups < (options.lookupLimit ?? 60)) {
        lookups++;
        try {
          const customer = row.customerId
            ? await fetchCustomer(admin, row.customerId)
            : await findCustomerByEmail(admin, row.email);
          note = customer
            ? `Existing customer, adds tag ${group?.customerTag ?? ''}`
            : options.createMissingCustomers
              ? `New customer, tag ${group?.customerTag ?? ''}${allowance}`
              : 'No store account yet: checkout sees them once they sign up';
        } catch {
          // The note is a hint; the import itself looks the customer up again.
        }
      }
      plan.push({ line: row.line, kind: 'NEW', fromGroup: null, note });
      continue;
    }
    const moved = employee.groupId !== row.groupId || employee.status !== 'ACTIVE';
    const renamed =
      (row.firstName !== null && row.firstName !== employee.firstName) ||
      (row.lastName !== null && row.lastName !== employee.lastName);
    if (moved) {
      const spent = balances.get(employee.id);
      const carried = spent ? netSpent(spent.summary) : 0;
      plan.push({
        line: row.line,
        kind: 'UPDATE',
        fromGroup: employee.status === 'ACTIVE' ? (employee.group?.name ?? null) : null,
        note:
          employee.status === 'ACTIVE'
            ? `Moves group.${carried > 0 ? ` Spent ${formatMinorPlain(carried, shop.currency)} carries over.` : ''}`
            : `Gets access back in ${group?.name ?? 'the group'}`,
      });
    } else if (renamed) {
      plan.push({ line: row.line, kind: 'UPDATE', fromGroup: null, note: 'Name changes' });
    } else {
      plan.push({
        line: row.line,
        kind: 'UNCHANGED',
        fromGroup: null,
        note: `Already in ${group?.name ?? 'the group'}`,
      });
    }
  }
  return plan;
}

/**
 * Saves the validated rows. For each employee it finds (or, if asked, creates) the Shopify customer and
 * makes sure the customer carries the group's tag, since the tag is what grants access at checkout.
 * Rows are independent: one failure is reported and the rest carry on.
 */
export async function importEmployees(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  rows: readonly EmployeeRow[],
  options: { createMissingCustomers: boolean; fileName?: string; emailNewPeople?: boolean },
): Promise<ImportOutcome> {
  const changes: ImportChange[] = [];
  const outcome: ImportOutcome = {
    created: 0,
    updated: 0,
    unchanged: 0,
    customersCreated: 0,
    customersLinked: 0,
    withoutCustomer: 0,
    failed: [],
  };
  const groups = new Map(
    (await prisma.group.findMany({ where: { shopDomain: shop.domain } })).map((group) => [group.id, group]),
  );
  const touched: string[] = [];
  const createdIds: string[] = [];

  for (const row of rows) {
    const group = groups.get(row.groupId);
    if (!group) {
      outcome.failed.push({ line: row.line, email: row.email, message: 'The group no longer exists' });
      continue;
    }
    try {
      const existing = await prisma.employee.findUnique({
        where: { shopDomain_email: { shopDomain: shop.domain, email: row.email } },
        include: { group: true },
      });

      // 1. Find the Shopify customer: the ID from the file, the one we already know, or by email.
      let customerId = row.customerId ?? existing?.customerId ?? null;
      let customerTags: string[] = [];
      let customerCreated = false;
      let tagsAdded: string[] = [];
      let stale: string[] = [];
      // Names from the store account fill in what the file leaves out.
      let accountName: { firstName: string | null; lastName: string | null } = { firstName: null, lastName: null };
      if (customerId) {
        const customer = await fetchCustomer(admin, customerId);
        if (!customer) throw new RowError(`Shopify has no customer ${customerId}`);
        customerTags = customer.tags;
        accountName = customer;
      } else {
        const customer = await findCustomerByEmail(admin, row.email);
        if (customer && !customer.verifiedEmail) {
          // Anyone can sign up on the storefront with a colleague's address; tagging that account would hand
          // it the colleague's access and allowance.
          throw new RowError(
            'A Shopify customer has this email but never confirmed it. Check it is theirs, then put its customer ID in the file.',
          );
        }
        if (customer) {
          customerId = customer.id;
          customerTags = customer.tags;
          accountName = customer;
          outcome.customersLinked++;
        } else if (options.createMissingCustomers) {
          const created = await createCustomer(admin, {
            email: row.email,
            firstName: row.firstName,
            lastName: row.lastName,
            tags: [group.customerTag],
          });
          customerId = created.id;
          customerTags = created.tags;
          customerCreated = true;
          tagsAdded = [group.customerTag];
          outcome.customersCreated++;
        }
      }

      // 2. Give the customer the group's tag.
      if (customerId) {
        if (!customerTags.includes(group.customerTag)) {
          await addTags(admin, customerId, [group.customerTag]);
          tagsAdded = [group.customerTag];
        }
        // The file says which group the person is in, so other groups' tags come off.
        const placed = tagsForGroup(customerTags, group, [...groups.values()]);
        stale = placed.remove;
        if (stale.length) await removeTags(admin, customerId, stale);
        customerTags = placed.tags;
      } else {
        outcome.withoutCustomer++;
      }

      // 3. Save the employee.
      const data = {
        firstName: row.firstName ?? existing?.firstName ?? accountName.firstName ?? null,
        lastName: row.lastName ?? existing?.lastName ?? accountName.lastName ?? null,
        customerId,
        groupId: group.id,
        tags: customerId ? customerTags.map((tag) => tag.toLowerCase()) : (existing?.tags ?? []),
        status: 'ACTIVE' as const,
        ...(existing?.groupId === group.id ? {} : { joinedGroupAt: new Date() }),
      };
      const after = {
        groupId: data.groupId,
        status: data.status,
        firstName: data.firstName,
        lastName: data.lastName,
        customerId: data.customerId,
      };
      const change = { after, customerId, tagsAdded, tagsRemoved: stale, customerCreated };
      if (!existing) {
        const created = await prisma.employee.create({ data: { ...data, shopDomain: shop.domain, email: row.email } });
        touched.push(created.id);
        createdIds.push(created.id);
        changes.push({ employeeId: created.id, created: true, before: null, ...change });
        outcome.created++;
      } else {
        const changed =
          existing.groupId !== data.groupId ||
          existing.customerId !== data.customerId ||
          existing.status !== 'ACTIVE' ||
          existing.firstName !== data.firstName ||
          existing.lastName !== data.lastName;
        if (changed || tagsAdded.length || stale.length) {
          changes.push({
            employeeId: existing.id,
            created: false,
            before: {
              groupId: existing.groupId,
              status: existing.status,
              firstName: existing.firstName,
              lastName: existing.lastName,
              customerId: existing.customerId,
              tags: existing.tags,
              joinedGroupAt: existing.joinedGroupAt?.toISOString() ?? null,
            },
            ...change,
          });
        }
        if (changed) {
          await prisma.employee.update({ where: { id: existing.id }, data });
          outcome.updated++;
        } else outcome.unchanged++;
        touched.push(existing.id);
      }
    } catch (error) {
      const message =
        error instanceof RowError
          ? error.message
          : error instanceof AdminApiError
            ? `Shopify: ${error.message}`
            : isUniqueViolation(error)
              ? 'That Shopify customer is already linked to another employee'
              : 'Could not be saved';
      if (!(error instanceof RowError) && !(error instanceof AdminApiError) && !isUniqueViolation(error)) {
        // The error's message can hold the row's email and names; log the code only.
        console.error('[import] row failed', error instanceof Error ? error.name : 'unknown', errorCode(error));
      }
      outcome.failed.push({ line: row.line, email: row.email, message });
    }
  }

  const fileName = (options.fileName ?? 'employees.csv').slice(0, 120);
  const batch = await prisma.$transaction(async (tx) => {
    await forgetOldImports(tx, shop.domain, new Date());
    const saved = await tx.importBatch.create({
      data: {
        shopDomain: shop.domain,
        fileName,
        actor,
        summary: {
          created: outcome.created,
          updated: outcome.updated,
          unchanged: outcome.unchanged,
          failed: outcome.failed.length,
        },
        changes: changes as unknown as Prisma.InputJsonValue,
        emailNewPeople: options.emailNewPeople ?? false,
      },
    });
    await audit(tx, shop.domain, {
      actor,
      action: 'employees.imported',
      subjectType: 'import',
      subjectId: saved.id,
      summary:
        `Imported ${fileName}: ${String(outcome.created)} new, ${plural(outcome.updated, 'update')}` +
        (outcome.customersCreated ? `, ${plural(outcome.customersCreated, 'store account')} created` : '') +
        (outcome.failed.length ? `, ${String(outcome.failed.length)} skipped` : ''),
      detail: { ...outcome, batchId: saved.id, failed: outcome.failed.map(({ line, message }) => ({ line, message })) },
    });
    return saved;
  });
  outcome.batchId = batch.id;
  await pushSnapshotsQuietly(shop, admin, { id: { in: touched } });

  if (options.emailNewPeople && createdIds.length) {
    const people = await prisma.employee.findMany({ where: { id: { in: createdIds } } });
    let queued = 0;
    for (const person of people) {
      const sent = await queueEmail(
        shop,
        person,
        'WELCOME',
        `welcome:${person.id}`,
        welcomeEmail(
          person.firstName ?? personName(person),
          shop.name || 'your store',
          `https://${shop.domain}/account`,
        ),
      );
      if (sent) queued++;
    }
    outcome.emailsQueued = queued;
  }
  return outcome;
}

export type UndoImportResult =
  | {
      ok: true;
      reverted: number;
      /** People changed since the import (moved, renamed, removed): left as they are now. */
      kept: string[];
      /** People Shopify refused to change back; undoing again retries only these. */
      failed: string[];
    }
  | { ok: false; message: string };

/**
 * Undoes a whole import within 24 hours: tags come back off (and other group tags back on), people it
 * added lose access (or are removed when nothing happened to them since), and people it changed go back to
 * how they were. Anyone changed since the import, or whose details were erased at their request, is left
 * as they are. Store accounts it created in Shopify stay, without the tag. A row Shopify refuses is
 * reported and the import stays undoable, so undoing again finishes the rest.
 */
export async function undoImport(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  batchId: string,
  now = new Date(),
): Promise<UndoImportResult> {
  const batch = await prisma.importBatch.findFirst({ where: { id: batchId, shopDomain: shop.domain } });
  if (batch && now.getTime() - batch.createdAt.getTime() > IMPORT_UNDO_MS) {
    await forgetOldImports(prisma, shop.domain, now);
    return { ok: false, message: 'Imports can be undone for 24 hours; this one is older' };
  }
  if (!batch) return { ok: false, message: 'That import no longer exists' };
  if (batch.undoneAt) return { ok: false, message: 'This import was already undone' };
  const changes = readImportChanges(batch.changes);
  if (!changes) return { ok: false, message: 'This import was saved in a form that cannot be undone' };

  const touched: string[] = [];
  const kept: string[] = [];
  const failed: string[] = [];
  let reverted = 0;
  for (const change of [...changes].reverse()) {
    if (change.undone) continue;
    const employee = await prisma.employee.findFirst({
      where: { id: change.employeeId, shopDomain: shop.domain },
      include: { _count: { select: { ledger: true } } },
    });
    if (!employee) {
      change.undone = true;
      continue;
    }
    if (employee.status === 'REDACTED' || employee.redactedAt || !unchangedSince(change.after, employee)) {
      kept.push(personName(employee));
      change.undone = true;
      continue;
    }
    try {
      if (change.customerId) {
        if (change.tagsAdded.length) await removeTags(admin, change.customerId, change.tagsAdded);
        if (change.tagsRemoved.length) await addTags(admin, change.customerId, change.tagsRemoved);
      }
    } catch (error) {
      if (!(error instanceof AdminApiError)) throw error;
      failed.push(personName(employee));
      continue;
    }
    await prisma.$transaction(async (tx) => {
      const before = change.before;
      if (change.created || !before) {
        if (employee._count.ledger === 0) await tx.employee.delete({ where: { id: employee.id } });
        else {
          await tx.employee.update({
            where: { id: employee.id },
            data: { status: 'INACTIVE', tags: employee.tags.filter((tag) => !change.tagsAdded.includes(tag)) },
          });
        }
        return;
      }
      await tx.employee.update({
        where: { id: employee.id },
        data: {
          groupId: before.groupId,
          status: before.status,
          firstName: before.firstName,
          lastName: before.lastName,
          customerId: before.customerId,
          tags: before.tags,
          joinedGroupAt: before.joinedGroupAt ? new Date(before.joinedGroupAt) : null,
        },
      });
      touched.push(employee.id);
    });
    change.undone = true;
    reverted++;
  }

  await prisma.$transaction(async (tx) => {
    await tx.importBatch.update({
      where: { id: batch.id },
      data: {
        changes: changes as unknown as Prisma.InputJsonValue,
        ...(failed.length ? {} : { undoneAt: now, undoneBy: actor }),
      },
    });
    await audit(tx, shop.domain, {
      actor,
      action: 'employees.import_undone',
      subjectType: 'import',
      subjectId: batch.id,
      summary:
        `Undid the import of ${batch.fileName}: ${plural(reverted, 'person', 'people')} put back` +
        (kept.length ? `, ${String(kept.length)} changed since and kept as they are` : '') +
        (failed.length ? `, ${String(failed.length)} still to undo (Shopify refused)` : ''),
    });
  });
  await pushSnapshotsQuietly(shop, admin, { id: { in: touched } });
  return { ok: true, reverted, kept, failed };
}

/** Offboarding: the customer loses the group tag (and with it access at checkout); history is kept. */
export async function removeAccess(shop: Shop, admin: AdminClient, actor: string, employeeId: string) {
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, shopDomain: shop.domain },
    include: { group: true },
  });
  if (!employee || employee.status !== 'ACTIVE') return false;
  if (employee.customerId && employee.group) await removeTags(admin, employee.customerId, [employee.group.customerTag]);
  await prisma.$transaction(async (tx) => {
    await tx.employee.update({
      where: { id: employee.id },
      data: {
        status: 'INACTIVE',
        tags: employee.tags.filter((tag) => tag !== employee.group?.customerTag),
      },
    });
    await audit(tx, shop.domain, {
      actor,
      action: 'employee.access_removed',
      subjectType: 'employee',
      subjectId: employee.id,
      summary: `Removed ${personName(employee)} from ${employee.group?.name ?? 'their group'}`,
    });
  });
  return true;
}

class RowError extends Error {}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
}
