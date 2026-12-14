// Customer groups and access rules. Every change is audited, bumps the config version and is pushed to
// the checkout validation; allowance changes also refresh the snapshots on the group's customers.

import { Prisma, type Group, type Shop } from '@prisma/client';
import { isUniqueViolation } from './unique-violation.server';
import prisma from '../db.server';
import { formatMinorPlain } from '../../shared/money';
import type { FieldErrors, GroupInput, RuleInput } from '../lib/forms';
import type { AdminClient } from './admin-client.server';
import { pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';
import { publicDemoCreateLimit } from './demo-limits.server';
import { bumpConfigVersion, currentFunctionConfig, pushFunctionConfigQuietly } from './sync.server';
import { ConfigTooLargeError } from '../lib/function-config-builder';
import { periodWindowAt } from '../lib/time-zones';
import { PERIOD_UNIT } from '../../shared/periods';
import { adoptTaggedCustomers, GROUP_ORDER, reassignEmployees } from './membership.server';

export type SaveResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldErrors }
  /** The group or rule to change is not this shop's, or no longer exists. */
  | { ok: false; notFound: true };

/** Thrown inside a save's transaction to roll it back; the save turns it into `notFound`. */
class NotFoundError extends Error {}

function uniqueField(error: unknown): string | null {
  if (!isUniqueViolation(error)) return null;
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  return Array.isArray(target) && target.includes('customerTag') ? 'customerTag' : 'name';
}

function describeGroup(group: Pick<Group, 'allowanceCents' | 'period'>, currency: string): string {
  return group.allowanceCents === null
    ? 'no allowance'
    : `${formatMinorPlain(group.allowanceCents, currency)} ${PERIOD_UNIT[group.period]}`;
}

type GroupFields = ReturnType<typeof pick>;

export interface FieldChange {
  label: string;
  before: string;
  after: string;
}

/** What an edit changed, in words: "order cap" from "$250.00" to "$300.00". */
export function groupChanges(before: GroupFields, after: GroupFields, currency: string): FieldChange[] {
  const moneyOrNone = (cents: number | null, none: string) =>
    cents === null ? none : formatMinorPlain(cents, currency);
  const countOrNone = (value: number | null) => (value === null ? 'no limit' : String(value));
  const fields: [string, string, string][] = [
    ['name', before.name, after.name],
    ['tag', before.customerTag, after.customerTag],
    ['priority', String(before.priority), String(after.priority)],
    ['reset', before.period.toLowerCase(), after.period.toLowerCase()],
    [
      'allowance',
      moneyOrNone(before.allowanceCents, 'no allowance'),
      moneyOrNone(after.allowanceCents, 'no allowance'),
    ],
    [
      'allowance type',
      before.issueStoreCredit ? 'store credit' : 'tracked balance',
      after.issueStoreCredit ? 'store credit' : 'tracked balance',
    ],
    ['most of one product', countOrNone(before.maxQuantityPerProduct), countOrNone(after.maxQuantityPerProduct)],
    ['order cap', moneyOrNone(before.maxOrderValueCents, 'no cap'), moneyOrNone(after.maxOrderValueCents, 'no cap')],
    ['orders per period', countOrNone(before.maxOrdersPerPeriod), countOrNone(after.maxOrdersPerPeriod)],
  ];
  return fields.filter(([, from, to]) => from !== to).map(([label, from, to]) => ({ label, before: from, after: to }));
}

function changeSummary(name: string, changes: FieldChange[]): string {
  if (changes.length === 0) return `Saved ${name} without changes`;
  if (changes.length === 1 && changes[0]) {
    const change = changes[0];
    return `Changed ${name} ${change.label} from ${change.before} to ${change.after}`;
  }
  return `Changed ${name}: ${changes.map((change) => `${change.label} ${change.before} to ${change.after}`).join(', ')}`;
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
  const limit = id ? null : await publicDemoCreateLimit('group', shop.domain);
  if (limit) return { ok: false, errors: { form: limit } };
  let group: Group;
  let moved: string[] = [];
  // Set inside the transaction callback, which TypeScript does not follow.
  let lookForTaggedCustomers = false as boolean;
  try {
    group = await prisma.$transaction(async (tx) => {
      if (id) {
        const existing = await tx.group.findFirst({ where: { id, shopDomain: shop.domain } });
        if (!existing) throw new NotFoundError('Group not found');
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
          const current = periodWindowAt(new Date(), shop.timezone, existing.period, shop.quarterStartMonth).key;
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
          summary: changeSummary(updated.name, groupChanges(pick(existing), pick(updated), shop.currency)),
          detail: {
            before: pick(existing),
            after: pick(updated),
            changes: groupChanges(pick(existing), pick(updated), shop.currency) as unknown as Prisma.InputJsonValue,
          },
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
    if (error instanceof NotFoundError) return { ok: false, notFound: true };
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
    maxOrdersPerPeriod: group.maxOrdersPerPeriod,
    enabled: group.enabled,
  };
}

/**
 * Pausing turns off the group's limits and allowance check at checkout. Its people stay in it (checkout still
 * picks it by priority, so the app and checkout agree on the group) and keep their history.
 */
export async function setGroupEnabled(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const changed = await prisma.$transaction(async (tx) => {
    const group = await tx.group.findFirst({ where: { id, shopDomain: shop.domain } });
    if (!group || group.enabled === enabled) return false;
    await tx.group.update({ where: { id }, data: { enabled } });
    await audit(tx, shop.domain, {
      actor,
      action: enabled ? 'group.resumed' : 'group.paused',
      subjectType: 'group',
      subjectId: id,
      summary: enabled ? `Turned ${group.name} back on` : `Paused ${group.name}: checkout no longer checks its limits`,
    });
    await bumpConfigVersion(shop.domain, tx);
    return true;
  });
  if (changed) await afterChange(shop, admin);
  return changed;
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
    anyGroup: input.anyGroup,
    maxPerOrder: input.maxPerOrder,
    mode: input.mode,
    message: input.message,
    enabled: input.enabled,
  };
  const summaryOf = (name: string) =>
    `${name} only for ${input.anyGroup ? 'anyone in a group' : input.allowedTags.join(', ')}` +
    (input.maxPerOrder ? `, up to ${String(input.maxPerOrder)} per order` : '');
  const limit = id ? null : await publicDemoCreateLimit('rule', shop.domain);
  if (limit) return { ok: false, errors: { form: limit } };
  let ruleId: string;
  try {
    ruleId = await prisma.$transaction(async (tx) => {
      let saved;
      if (id) {
        const existing = await tx.accessRule.findFirst({ where: { id, shopDomain: shop.domain } });
        if (!existing) throw new NotFoundError('Rule not found');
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
    if (error instanceof NotFoundError) return { ok: false, notFound: true };
    if (error instanceof ConfigTooLargeError) return { ok: false, errors: { form: error.message } };
    throw error;
  }
  await afterChange(shop, admin);
  return { ok: true, value: { id: ruleId } };
}

/** Turns a rule off (keeping who paused it and when) or back on. */
export async function setRuleEnabled(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  id: string,
  enabled: boolean,
): Promise<boolean> {
  const changed = await prisma.$transaction(async (tx) => {
    const rule = await tx.accessRule.findFirst({ where: { id, shopDomain: shop.domain } });
    if (!rule || rule.enabled === enabled) return false;
    await tx.accessRule.update({
      where: { id },
      data: enabled ? { enabled, pausedAt: null, pausedBy: null } : { enabled, pausedAt: new Date(), pausedBy: actor },
    });
    await audit(tx, shop.domain, {
      actor,
      action: enabled ? 'rule.resumed' : 'rule.paused',
      subjectType: 'rule',
      subjectId: id,
      summary: enabled ? `Turned the ${rule.name} rule back on` : `Paused the ${rule.name} rule`,
    });
    await bumpConfigVersion(shop.domain, tx);
    return true;
  });
  if (changed) await afterChange(shop, admin);
  return changed;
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
