// Employees: the list with balances, one employee's ledger, the CSV import and removing access.

import type { Prisma, Shop } from '@prisma/client';
import prisma from '../db.server';
import type { EmployeeRow } from '../lib/employee-csv';
import { AdminApiError, type AdminClient } from './admin-client.server';
import { addTags, createCustomer, fetchCustomer, findCustomerByEmail, removeTags } from './admin-operations.server';
import { balanceFor, balancesFor, pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';
import { plural } from '../lib/format';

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
  options: { createMissingCustomers: boolean },
): Promise<ImportOutcome> {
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
      if (customerId) {
        const customer = await fetchCustomer(admin, customerId);
        if (!customer) throw new RowError(`Shopify has no customer ${customerId}`);
        customerTags = customer.tags;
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
          outcome.customersCreated++;
        }
      }

      // 2. Give the customer the group's tag.
      if (customerId) {
        if (!customerTags.includes(group.customerTag)) await addTags(admin, customerId, [group.customerTag]);
        // The file says which group the person is in: other groups' tags come off, or a group with a lower
        // priority number would keep them. Tags that are not group tags are left alone.
        const otherGroupTags = new Set(
          [...groups.values()].filter((other) => other.id !== group.id).map((other) => other.customerTag),
        );
        const stale = customerTags.filter((tag) => otherGroupTags.has(tag.toLowerCase()));
        if (stale.length) await removeTags(admin, customerId, stale);
        customerTags = [...new Set([...customerTags.filter((tag) => !stale.includes(tag)), group.customerTag])];
      } else {
        outcome.withoutCustomer++;
      }

      // 3. Save the employee.
      const data = {
        firstName: row.firstName ?? existing?.firstName ?? null,
        lastName: row.lastName ?? existing?.lastName ?? null,
        customerId,
        groupId: group.id,
        tags: customerId ? customerTags.map((tag) => tag.toLowerCase()) : (existing?.tags ?? []),
        status: 'ACTIVE' as const,
      };
      if (!existing) {
        const created = await prisma.employee.create({ data: { ...data, shopDomain: shop.domain, email: row.email } });
        touched.push(created.id);
        outcome.created++;
      } else {
        const changed =
          existing.groupId !== data.groupId ||
          existing.customerId !== data.customerId ||
          existing.status !== 'ACTIVE' ||
          existing.firstName !== data.firstName ||
          existing.lastName !== data.lastName;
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

  await audit(prisma, shop.domain, {
    actor,
    action: 'employees.imported',
    subjectType: 'employee',
    summary:
      `Imported ${plural(rows.length, 'row')}: ${String(outcome.created)} new, ${String(outcome.updated)} updated` +
      (outcome.customersCreated ? `, ${plural(outcome.customersCreated, 'Shopify customer')} created` : '') +
      (outcome.failed.length ? `, ${outcome.failed.length} failed` : ''),
    detail: { ...outcome, failed: outcome.failed.map(({ line, message }) => ({ line, message })) },
  });
  await pushSnapshotsQuietly(shop, admin, { id: { in: touched } });
  return outcome;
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
      summary: `Removed ${employee.email ?? 'an employee'} from ${employee.group?.name ?? 'their group'}`,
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
