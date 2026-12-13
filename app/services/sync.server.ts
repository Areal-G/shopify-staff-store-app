// Keeps Shopify in step with the app: the checkout validation that runs the Function, and the two JSON
// metafields on it (the rules, and the input-query variables).

import type { Shop } from '@prisma/client';
import prisma from '../db.server';
import { CONFIG_KEY, INPUT_VARIABLES_KEY, METAFIELD_NAMESPACE } from '../../shared/function-config';
import { buildFunctionConfig } from '../lib/function-config-builder';
import type { AdminClient } from './admin-client.server';
import { createValidation, setJsonMetafields, setValidationEnabled } from './admin-operations.server';
import { audit } from './audit.server';

export const FUNCTION_HANDLE = 'staff-store-validation';
export const VALIDATION_TITLE = 'Staff store rules';

type Db = Pick<typeof prisma, 'group' | 'accessRule'>;

/** Builds the config from the database; throws ConfigTooLargeError when it would not fit the Function. */
export async function currentFunctionConfig(shop: Shop, db: Db = prisma) {
  const groups = await db.group.findMany({ where: { shopDomain: shop.domain } });
  const rules = await db.accessRule.findMany({ where: { shopDomain: shop.domain }, orderBy: { createdAt: 'asc' } });
  return buildFunctionConfig(
    shop.currency,
    groups,
    rules.map((rule) => ({ ...rule, collections: rule.collections as { id: string; title: string }[] })),
  );
}

/** Writes the current rules to the validation. Does nothing until checkout rules have been turned on. */
export async function pushFunctionConfig(shop: Shop, admin: AdminClient): Promise<boolean> {
  if (!shop.validationId) return false;
  const { config, variables } = await currentFunctionConfig(shop);
  await setJsonMetafields(admin, [
    { ownerId: shop.validationId, namespace: METAFIELD_NAMESPACE, key: CONFIG_KEY, value: config },
    { ownerId: shop.validationId, namespace: METAFIELD_NAMESPACE, key: INPUT_VARIABLES_KEY, value: variables },
  ]);
  await prisma.shop.update({ where: { domain: shop.domain }, data: { configSyncedAt: new Date() } });
  return true;
}

/** Push after a change; a failure is logged and shown on the settings page instead of failing the save. */
export async function pushFunctionConfigQuietly(shop: Shop, admin: AdminClient): Promise<void> {
  try {
    await pushFunctionConfig(shop, admin);
  } catch (error) {
    console.error('[sync] could not push the checkout rules', error);
    await prisma.shop.update({ where: { domain: shop.domain }, data: { configSyncedAt: null } });
  }
}

export async function bumpConfigVersion(shopDomain: string, db: Pick<typeof prisma, 'shop'> = prisma) {
  await db.shop.update({ where: { domain: shopDomain }, data: { configVersion: { increment: 1 } } });
}

/** Turns checkout rules on: creates the validation the first time, then writes the rules to it. */
export async function enableCheckoutRules(shop: Shop, admin: AdminClient, actor: string): Promise<Shop> {
  let validationId = shop.validationId;
  // Write the rules before the validation goes live when it already exists, so it never runs stale.
  if (validationId) {
    await pushFunctionConfig(shop, admin);
    await setValidationEnabled(admin, validationId, true);
  } else {
    const validation = await createValidation(admin, FUNCTION_HANDLE, VALIDATION_TITLE);
    validationId = validation.id;
    await pushFunctionConfig({ ...shop, validationId }, admin);
  }
  return prisma.$transaction(async (tx) => {
    const updated = await tx.shop.update({
      where: { domain: shop.domain },
      data: { validationId, validationEnabled: true, configSyncedAt: new Date() },
    });
    await audit(tx, shop.domain, {
      actor,
      action: 'checkout_rules.enabled',
      subjectType: 'shop',
      summary: 'Turned checkout rules on',
      detail: { validationId },
    });
    return updated;
  });
}

export async function disableCheckoutRules(shop: Shop, admin: AdminClient, actor: string): Promise<Shop> {
  if (shop.validationId) await setValidationEnabled(admin, shop.validationId, false);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.shop.update({ where: { domain: shop.domain }, data: { validationEnabled: false } });
    await audit(tx, shop.domain, {
      actor,
      action: 'checkout_rules.disabled',
      subjectType: 'shop',
      summary: 'Turned checkout rules off',
    });
    return updated;
  });
}
