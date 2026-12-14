// Keeps Shopify in step with the app: the checkout validation that runs the Function, and the two JSON
// metafields on it (the rules, and the input-query variables).

import type { EnforcementMode, Shop } from '@prisma/client';
import prisma from '../db.server';
import { CONFIG_KEY, INPUT_VARIABLES_KEY, METAFIELD_NAMESPACE } from '../../shared/function-config';
import { buildFunctionConfig } from '../lib/function-config-builder';
import type { AdminClient } from './admin-client.server';
import { createValidation, setJsonMetafields, setValidationEnabled } from './admin-operations.server';
import { audit } from './audit.server';
import { ruleCollections } from '../lib/rule-collections';

export const FUNCTION_HANDLE = 'staff-store-validation';
export const VALIDATION_TITLE = 'Staff store rules';

type Db = Pick<typeof prisma, 'group' | 'accessRule' | 'shop'>;

/** Builds the config from the database; throws ConfigTooLargeError when it would not fit the Function. */
export async function currentFunctionConfig(shop: Pick<Shop, 'domain'>, db: Db = prisma) {
  const row = await db.shop.findUniqueOrThrow({ where: { domain: shop.domain } });
  const groups = await db.group.findMany({ where: { shopDomain: shop.domain } });
  const rules = await db.accessRule.findMany({ where: { shopDomain: shop.domain }, orderBy: { createdAt: 'asc' } });
  return buildFunctionConfig(
    row.currency,
    groups,
    rules.map((rule) => ({ ...rule, collections: ruleCollections(rule.collections) })),
    {
      mode: row.enforcementMode === 'WARN' ? 'WARN' : 'BLOCK',
      quarterStartMonth: row.quarterStartMonth,
      messages: row.checkoutMessages,
    },
  );
}

/**
 * Writes the current rules to the validation. Does nothing until checkout rules have been turned on.
 *
 * Two saves close together push in parallel, and the older push can land last. So after writing, the
 * config version is read again: if a save happened meanwhile, the rules are written again. The last push to
 * finish always checks the latest version, so Shopify ends up with the latest rules.
 */
export async function pushFunctionConfig(shop: Shop, admin: AdminClient): Promise<boolean> {
  const validationId = shop.validationId;
  if (!validationId) return false;
  let version = (await prisma.shop.findUniqueOrThrow({ where: { domain: shop.domain } })).configVersion;
  for (let round = 0; round < 3; round++) {
    const { config, variables } = await currentFunctionConfig(shop);
    await setJsonMetafields(admin, [
      { ownerId: validationId, namespace: METAFIELD_NAMESPACE, key: CONFIG_KEY, value: config },
      { ownerId: validationId, namespace: METAFIELD_NAMESPACE, key: INPUT_VARIABLES_KEY, value: variables },
    ]);
    const synced = await prisma.shop.updateMany({
      where: { domain: shop.domain, configVersion: version },
      data: { configSyncedAt: new Date() },
    });
    if (synced.count === 1) return true;
    version = (await prisma.shop.findUniqueOrThrow({ where: { domain: shop.domain } })).configVersion;
  }
  throw new Error('the rules kept changing while they were being sent; try Sync now');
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

/**
 * Turns checkout rules on. The first time, the validation is created switched off and its id is saved at
 * once, so a failure later never leaves a second validation behind. The rules are written before it goes
 * live, so it never runs without them.
 */
export async function enableCheckoutRules(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  options: { audit?: boolean } = {},
): Promise<Shop> {
  let validationId = shop.validationId;
  if (!validationId) {
    const validation = await createValidation(admin, FUNCTION_HANDLE, VALIDATION_TITLE);
    validationId = validation.id;
    await prisma.shop.update({ where: { domain: shop.domain }, data: { validationId } });
  }
  await pushFunctionConfig({ ...shop, validationId }, admin);
  await setValidationEnabled(admin, validationId, true);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.shop.update({
      where: { domain: shop.domain },
      // Turning the validation on from elsewhere (an older page, the seed) means blocking.
      data: {
        validationId,
        validationEnabled: true,
        ...(shop.enforcementMode === 'OFF' ? { enforcementMode: 'BLOCK' as const } : {}),
      },
    });
    if (options.audit === false) return updated;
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

export const MODE_LABEL: Record<EnforcementMode, string> = {
  BLOCK: 'Block checkout',
  WARN: 'Warn only',
  OFF: 'Off',
};

/**
 * Block and Warn only both need the validation running in Shopify (Warn only so the rules and messages stay
 * in place, with the Function letting carts through); Off turns it off. Balances count orders in every mode.
 */
export async function setEnforcementMode(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  mode: EnforcementMode,
): Promise<Shop> {
  if (mode === shop.enforcementMode && (mode === 'OFF') === !shop.validationEnabled) return shop;
  const before = shop.enforcementMode;
  await prisma.shop.update({ where: { domain: shop.domain }, data: { enforcementMode: mode } });
  await bumpConfigVersion(shop.domain);
  const next = { ...shop, enforcementMode: mode };
  try {
    if (mode === 'OFF') await disableCheckoutRules(next, admin, actor, { audit: false });
    else if (shop.validationEnabled) await pushFunctionConfig(next, admin);
    else await enableCheckoutRules(next, admin, actor, { audit: false });
  } catch (error) {
    // Shopify refused: keep what checkout really does.
    await prisma.shop.update({ where: { domain: shop.domain }, data: { enforcementMode: before } });
    throw error;
  }
  await audit(prisma, shop.domain, {
    actor,
    action: 'checkout_rules.mode_changed',
    subjectType: 'shop',
    summary: `Changed what checkout does from ${MODE_LABEL[before]} to ${MODE_LABEL[mode]}`,
    detail: { before, after: mode },
  });
  return prisma.shop.findUniqueOrThrow({ where: { domain: shop.domain } });
}

export async function disableCheckoutRules(
  shop: Shop,
  admin: AdminClient,
  actor: string,
  options: { audit?: boolean } = {},
): Promise<Shop> {
  if (shop.validationId) await setValidationEnabled(admin, shop.validationId, false);
  return prisma.$transaction(async (tx) => {
    const updated = await tx.shop.update({
      where: { domain: shop.domain },
      data: { validationEnabled: false, enforcementMode: 'OFF' },
    });
    if (options.audit === false) return updated;
    await audit(tx, shop.domain, {
      actor,
      action: 'checkout_rules.disabled',
      subjectType: 'shop',
      summary: 'Turned checkout rules off',
    });
    return updated;
  });
}
