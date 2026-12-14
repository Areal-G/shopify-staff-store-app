// Which group an employee is in. The checkout Function decides it from the customer's live tags: the first
// group, by priority, whose tag they carry. The app must agree, or spend would be counted against one
// group while checkout applies another. Everything that changes groups or tags ends up here.

import { createHash } from 'node:crypto';
import type { Group, Prisma, Shop } from '@prisma/client';
import prisma from '../db.server';
import type { AdminClient } from './admin-client.server';
import { findCustomersByTag } from './admin-operations.server';
import { pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';

type Tx = Prisma.TransactionClient;

/** The order the Function checks groups in (see buildFunctionConfig). */
export const GROUP_ORDER: Prisma.GroupOrderByWithRelationInput[] = [{ priority: 'asc' }, { name: 'asc' }];

export function groupForTags<G extends Pick<Group, 'customerTag'>>(
  orderedGroups: readonly G[],
  tags: readonly string[],
): G | null {
  return orderedGroups.find((group) => tags.includes(group.customerTag)) ?? null;
}

/**
 * The tag changes that put a customer in `target`: its tag on, and every other group's tag off. Tags that
 * are not group tags are left alone. Other group tags must come off, or a group with a lower priority
 * number would keep the person and checkout would apply it instead.
 */
export function tagsForGroup<G extends Pick<Group, 'id' | 'customerTag'>>(
  customerTags: readonly string[],
  target: G,
  groups: readonly G[],
): { add: string[]; remove: string[]; tags: string[] } {
  const others = new Set(groups.filter((group) => group.id !== target.id).map((group) => group.customerTag));
  const remove = customerTags.filter((tag) => others.has(tag.toLowerCase()));
  const add = customerTags.some((tag) => tag.toLowerCase() === target.customerTag) ? [] : [target.customerTag];
  const tags = [...new Set([...customerTags.filter((tag) => !remove.includes(tag)), target.customerTag])];
  return { add, remove, tags };
}

/**
 * After customers/redact the employee row keeps only a one-way hash of the customer id, so a later webhook
 * for the same customer is recognised and ignored instead of bringing their details back.
 */
export function redactedCustomerMarker(customerId: string): string {
  return `redacted:${createHash('sha256').update(customerId).digest('hex').slice(0, 40)}`;
}

/**
 * Puts employees in the group the Function will apply: the first by priority among the tags last seen in
 * Shopify. Employees without a Shopify customer are left as imported (they cannot check out yet). Returns
 * the ids whose group or status changed.
 */
export async function reassignEmployees(
  tx: Tx,
  shopDomain: string,
  actor: string,
  employeeIds?: readonly string[],
): Promise<string[]> {
  const groups = await tx.group.findMany({ where: { shopDomain }, orderBy: GROUP_ORDER });
  const employees = await tx.employee.findMany({
    where: {
      shopDomain,
      status: { not: 'REDACTED' },
      customerId: { not: null },
      ...(employeeIds ? { id: { in: [...employeeIds] } } : {}),
    },
    include: { group: true },
  });
  const changed: string[] = [];
  for (const employee of employees) {
    const group = groupForTags(groups, employee.tags);
    const status = group ? 'ACTIVE' : 'INACTIVE';
    // Without a group tag the last group stays on record (for the history), without access.
    const groupId = group?.id ?? employee.groupId;
    if (groupId === employee.groupId && status === employee.status) continue;
    await tx.employee.update({
      where: { id: employee.id },
      data: { groupId, status, ...(groupId !== employee.groupId ? { joinedGroupAt: new Date() } : {}) },
    });
    const who = employee.email ?? 'An employee';
    await audit(tx, shopDomain, {
      actor,
      action: group ? 'employee.group_changed' : 'employee.access_lost',
      subjectType: 'employee',
      subjectId: employee.id,
      summary: group
        ? employee.status === 'ACTIVE' && employee.group
          ? `${who} moved from ${employee.group.name} to ${group.name}`
          : `${who} is now in ${group.name}`
        : `${who} no longer carries a group tag and lost access`,
      detail: { tags: employee.tags },
    });
    changed.push(employee.id);
  }
  return changed;
}

/**
 * When a group is created (or gets a new tag), customers who already carry its tag become employees, so
 * their orders are counted from the start. Pages through Shopify's customer search.
 */
export async function adoptTaggedCustomers(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  group: Group,
): Promise<number> {
  const customers = await findCustomersByTag(admin, group.customerTag);
  const touched: string[] = [];
  let added = 0;
  for (const customer of customers) {
    const tags = [...new Set(customer.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))];
    const email = customer.email?.trim().toLowerCase() || null;
    const id = await prisma.$transaction(async (tx) => {
      if (
        await tx.employee.findUnique({
          where: {
            shopDomain_customerId: { shopDomain: shop.domain, customerId: redactedCustomerMarker(customer.id) },
          },
        })
      ) {
        return null;
      }
      const known = await tx.employee.findUnique({
        where: { shopDomain_customerId: { shopDomain: shop.domain, customerId: customer.id } },
      });
      if (known) {
        await tx.employee.update({ where: { id: known.id }, data: { tags } });
        return known.id;
      }
      const byEmail = email
        ? await tx.employee.findUnique({ where: { shopDomain_email: { shopDomain: shop.domain, email } } })
        : null;
      if (byEmail && !byEmail.customerId && customer.verifiedEmail) {
        await tx.employee.update({ where: { id: byEmail.id }, data: { customerId: customer.id, tags } });
        return byEmail.id;
      }
      const created = await tx.employee.create({
        data: {
          shopDomain: shop.domain,
          customerId: customer.id,
          // An address another employee already uses is left off rather than taken from them.
          email: byEmail ? null : email,
          firstName: customer.firstName,
          lastName: customer.lastName,
          tags,
          groupId: group.id,
          joinedGroupAt: new Date(),
          status: 'INACTIVE',
        },
      });
      added++;
      return created.id;
    });
    if (id) touched.push(id);
  }
  const changed = await prisma.$transaction(async (tx) => {
    const ids = await reassignEmployees(tx, shop.domain, actor, touched);
    if (customers.length) {
      await audit(tx, shop.domain, {
        actor,
        action: 'group.customers_found',
        subjectType: 'group',
        subjectId: group.id,
        summary: `Found ${String(customers.length)} Shopify ${customers.length === 1 ? 'customer' : 'customers'} already tagged "${group.customerTag}"; ${String(added)} added as employees`,
      });
    }
    return ids;
  });
  await pushSnapshotsQuietly(shop, admin, { id: { in: [...new Set([...touched, ...changed])] } });
  return added;
}
