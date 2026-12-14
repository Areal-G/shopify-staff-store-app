// Customer groups and access rules. Every change is audited, bumps the config version and is pushed to
// the checkout validation; allowance changes also refresh the snapshots on the group's customers.

import { Prisma, type Group, type Shop } from '@prisma/client';
import prisma from '../db.server';
import { formatMinorPlain } from '../../shared/money';
import type { FieldErrors, GroupInput, RuleInput } from '../lib/forms';
import type { AdminClient } from './admin-client.server';
import { pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';
import { bumpConfigVersion, currentFunctionConfig, pushFunctionConfigQuietly } from './sync.server';
import { ConfigTooLargeError } from '../lib/function-config-builder';
import { periodWindowAt } from '../lib/time-zones';
import { adoptTaggedCustomers, GROUP_ORDER, reassignEmployees } from './membership.server';

export type SaveResult<T> = { ok: true; value: T } | { ok: false; errors: FieldErrors };

function uniqueField(error: unknown): string | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return null;
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  return Array.isArray(target) && target.includes('customerTag') ? 'customerTag' : 'name';
}

function describeGroup(group: Pick<Group, 'allowanceCents' | 'period'>, currency: string): string {
  return group.allowanceCents === null
    ? 'no allowance'
    : `${formatMinorPlain(group.allowanceCents, currency)} per ${group.period.toLowerCase()}`;
}

async function afterChange(shop: Shop, admin: AdminClient, groupId?: string, movedEmployeeIds: string[] = []) {
  await pushFunctionConfigQuietly(shop, admin);
  if (groupId) await pushSnapshotsQuietly(shop, admin, { groupId });
  if (movedEmployeeIds.length) await pushSnapshotsQuietly(shop, admin, { id: { in: movedEmployeeIds } });
}

/** Shopify's customer search can fail without undoing the save; Sync now is not needed, saving again retries. */
async function adoptQuietly(shop: Shop, admin: AdminClient, actor: string, group: Group) {
  try {
    await adoptTaggedCustomers(shop, admin, actor, group);
  } catch (error) {
    console.error('[groups] could not look up customers already tagged', group.customerTag, error);
  }
}

export async function listGroups(shopDomain: string) {
  return prisma.group.findMany({
    where: { shopDomain },
    orderBy: GROUP_ORDER,
    include: { _count: { select: { employees: { where: { status: 'ACTIVE' } } } } },
  });
}

export async function getGroup(shopDomain: string, id: string) {
  return prisma.group.findFirst({ where: { id, shopDomain } });
}

export async function saveGroup(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  id: string | null,
  input: GroupInput,
): Promise<SaveResult<Group>> {
  let group: Group;
  let moved: string[] = [];
  // Set inside the transaction callback, which TypeScript does not follow.
  let lookForTaggedCustomers = false as boolean;
  try {
    group = await prisma.$transaction(async (tx) => {
      if (id) {
        const existing = await tx.group.findFirst({ where: { id, shopDomain: shop.domain } });
        if (!existing) throw new Response('Group not found', { status: 404 });
        if (existing.customerTag !== input.customerTag) {
          const members = await tx.employee.count({ where: { groupId: id } });
          if (members > 0) {
            throw new FieldError(
              'customerTag',
              'The tag cannot change while the group has employees: their customers carry it',
            );
          }
        }
        if (existing.period !== input.period) {
          // Spend in the current period would be split across two period keys, and the old period's store
          // credit would still be valid while the new period issues more.
          const current = periodWindowAt(new Date(), shop.timezone, existing.period).key;
          const entries = await tx.ledgerEntry.count({
            where: { shopDomain: shop.domain, periodKey: current, employee: { groupId: id } },
          });
          if (entries > 0) {
            throw new FieldError(
              'period',
              'This period already has orders or top-ups. Change it after the period ends, or create a new group.',
            );
          }
        }
        const updated = await tx.group.update({ where: { id }, data: input });
        lookForTaggedCustomers = existing.customerTag !== updated.customerTag;
        await audit(tx, shop.domain, {
          actor,
          action: 'group.updated',
          subjectType: 'group',
          subjectId: id,
          summary: `Updated group ${updated.name} (${describeGroup(updated, shop.currency)})`,
          detail: { before: pick(existing), after: pick(updated) },
        });
        await bumpConfigVersion(shop.domain, tx);
        await currentFunctionConfig(shop, tx);
        // A new priority can change which group wins for customers who carry two group tags.
        moved = await reassignEmployees(tx, shop.domain, actor);
        return updated;
      }
      const created = await tx.group.create({ data: { ...input, shopDomain: shop.domain } });
      await audit(tx, shop.domain, {
        actor,
        action: 'group.created',
        subjectType: 'group',
        subjectId: created.id,
        summary: `Created group ${created.name} for customers tagged "${created.customerTag}" (${describeGroup(created, shop.currency)})`,
        detail: pick(created),
      });
      await bumpConfigVersion(shop.domain, tx);
      await currentFunctionConfig(shop, tx);
      moved = await reassignEmployees(tx, shop.domain, actor);
      lookForTaggedCustomers = true;
      return created;
    });
  } catch (error) {
    if (error instanceof FieldError) return { ok: false, errors: { [error.field]: error.message } };
    if (error instanceof ConfigTooLargeError) return { ok: false, errors: { form: error.message } };
    const field = uniqueField(error);
    if (field) {
      return {
        ok: false,
        errors: {
          [field]: field === 'customerTag' ? 'Another group already uses this tag' : 'Another group has this name',
        },
      };
    }
    throw error;
  }
  await afterChange(shop, admin, group.id, moved);
  if (lookForTaggedCustomers) await adoptQuietly(shop, admin, actor, group);
  return { ok: true, value: group };
}

export async function deleteGroup(shop: Shop, admin: AdminClient, actor: string, id: string): Promise<boolean> {
  let moved: string[] = [];
  const deleted = await prisma.$transaction(async (tx) => {
    const group = await tx.group.findFirst({ where: { id, shopDomain: shop.domain } });
    if (!group) return null;
    const members = await tx.employee.findMany({ where: { groupId: id }, select: { id: true } });
    await tx.group.delete({ where: { id } });
    // Employees stay with their history. Those carrying another group's tag move to it (as checkout will
    // treat them); the others lose access.
    moved = await reassignEmployees(
      tx,
      shop.domain,
      actor,
      members.map((member) => member.id),
    );
    await tx.employee.updateMany({
      where: { id: { in: members.map((member) => member.id) }, groupId: null },
      data: { status: 'INACTIVE' },
    });
    await bumpConfigVersion(shop.domain, tx);
    await audit(tx, shop.domain, {
      actor,
      action: 'group.deleted',
      subjectType: 'group',
      subjectId: id,
      summary: `Deleted group ${group.name}`,
      detail: pick(group),
    });
    return group;
  });
  if (deleted) await afterChange(shop, admin, undefined, moved);
  return deleted !== null;
}

function pick(group: Group) {
  return {
    name: group.name,
    customerTag: group.customerTag,
    priority: group.priority,
    period: group.period,
    allowanceCents: group.allowanceCents,
    issueStoreCredit: group.issueStoreCredit,
    maxQuantityPerProduct: group.maxQuantityPerProduct,
    maxOrderValueCents: group.maxOrderValueCents,
  };
}

class FieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

// Access rules

export async function listRules(shopDomain: string) {
  return prisma.accessRule.findMany({ where: { shopDomain }, orderBy: { createdAt: 'asc' } });
}

export async function getRule(shopDomain: string, id: string) {
  return prisma.accessRule.findFirst({ where: { id, shopDomain } });
}

export async function saveRule(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  id: string | null,
  input: RuleInput,
): Promise<SaveResult<{ id: string }>> {
  const data = {
    name: input.name,
    collections: input.collections,
    allowedTags: [...input.allowedTags],
    message: input.message,
    enabled: input.enabled,
  };
  const summaryOf = (name: string) =>
    `${name}: ${input.collections.map((collection) => collection.title).join(', ')} only for ${input.allowedTags.join(', ')}`;
  let ruleId: string;
  try {
    ruleId = await prisma.$transaction(async (tx) => {
      let saved;
      if (id) {
        const existing = await tx.accessRule.findFirst({ where: { id, shopDomain: shop.domain } });
        if (!existing) throw new Response('Rule not found', { status: 404 });
        saved = await tx.accessRule.update({ where: { id }, data });
        await audit(tx, shop.domain, {
          actor,
          action: 'rule.updated',
          subjectType: 'rule',
          subjectId: id,
          summary: `Updated access rule ${summaryOf(saved.name)}${saved.enabled ? '' : ' (off)'}`,
          detail: { before: { ...existing, createdAt: undefined, updatedAt: undefined }, after: data },
        });
      } else {
        saved = await tx.accessRule.create({ data: { ...data, shopDomain: shop.domain } });
        await audit(tx, shop.domain, {
          actor,
          action: 'rule.created',
          subjectType: 'rule',
          subjectId: saved.id,
          summary: `Created access rule ${summaryOf(saved.name)}`,
          detail: data,
        });
      }
      await bumpConfigVersion(shop.domain, tx);
      // Throws ConfigTooLargeError, rolling the change back, if the Function could not hold it.
      await currentFunctionConfig(shop, tx);
      return saved.id;
    });
  } catch (error) {
    if (error instanceof ConfigTooLargeError) return { ok: false, errors: { form: error.message } };
    throw error;
  }
  await afterChange(shop, admin);
  return { ok: true, value: { id: ruleId } };
}

export async function deleteRule(shop: Shop, admin: AdminClient, actor: string, id: string): Promise<boolean> {
  const deleted = await prisma.$transaction(async (tx) => {
    const rule = await tx.accessRule.findFirst({ where: { id, shopDomain: shop.domain } });
    if (!rule) return false;
    await tx.accessRule.delete({ where: { id } });
    await bumpConfigVersion(shop.domain, tx);
    await audit(tx, shop.domain, {
      actor,
      action: 'rule.deleted',
      subjectType: 'rule',
      subjectId: id,
      summary: `Deleted access rule ${rule.name}`,
    });
    return true;
  });
  if (deleted) await afterChange(shop, admin);
  return deleted;
}
