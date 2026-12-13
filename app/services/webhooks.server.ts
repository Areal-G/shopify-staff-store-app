// What each webhook does. The routes in app/routes/webhooks.*.tsx verify the HMAC (authenticate.webhook)
// and call these. Every handler runs inside processOnce: the delivery is recorded in the same transaction as
// its effect, so Shopify's retries and duplicate deliveries change nothing the second time.

import { Prisma, type Shop } from '@prisma/client';
import prisma from '../db.server';
import { decimalToMinor, formatMinorPlain } from '../../shared/money';
import { normalizeTag } from '../lib/function-config-builder';
import { periodWindowAt } from '../lib/time-zones';
import type { AdminClient } from './admin-client.server';
import { pushSnapshotsQuietly } from './allowances.server';
import { audit } from './audit.server';

export type WebhookOutcome = 'processed' | 'ignored' | 'duplicate';

export interface Delivery {
  /** X-Shopify-Event-Id when Shopify sends one, else X-Shopify-Webhook-Id. */
  id: string;
  shop: string;
  topic: string;
}

type Tx = Prisma.TransactionClient;

/**
 * Runs `effect` once per delivery id. A second delivery of the same event, even at the same moment, hits the
 * primary key on WebhookDelivery and rolls back with nothing applied.
 */
export async function processOnce(
  delivery: Delivery,
  effect: (tx: Tx) => Promise<Exclude<WebhookOutcome, 'duplicate'>>,
): Promise<WebhookOutcome> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.webhookDelivery.create({ data: { id: delivery.id, shopDomain: delivery.shop, topic: delivery.topic } });
      return effect(tx);
    });
  } catch (error) {
    if (isDuplicateDelivery(error)) return 'duplicate';
    throw error;
  }
}

/** Our own delivery row, or a ledger entry that another delivery of the same order already wrote. */
function isDuplicateDelivery(error: unknown): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const meta = (error.meta ?? {}) as { modelName?: unknown; target?: unknown };
  const target = Array.isArray(meta.target) ? meta.target.map(String) : [];
  if (meta.modelName === 'WebhookDelivery') return true;
  return meta.modelName === 'LedgerEntry' && target.includes('idempotencyKey');
}

export function customerGid(id: unknown): string | null {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `gid://shopify/Customer/${id}`;
  if (typeof id === 'string' && /^\d+$/.test(id)) return `gid://shopify/Customer/${id}`;
  if (typeof id === 'string' && /^gid:\/\/shopify\/Customer\/\d+$/.test(id)) return id;
  return null;
}

// orders/create and orders/cancelled

export interface OrderPayload {
  id?: number | string;
  admin_graphql_api_id?: string;
  name?: string;
  created_at?: string;
  currency?: string;
  current_subtotal_price?: string;
  current_subtotal_price_set?: { shop_money?: { amount?: string; currency_code?: string } };
  customer?: { id?: number | string; admin_graphql_api_id?: string } | null;
}

function orderGid(payload: OrderPayload): string | null {
  if (payload.admin_graphql_api_id) return payload.admin_graphql_api_id;
  return payload.id === undefined ? null : `gid://shopify/Order/${String(payload.id)}`;
}

/** The order's subtotal in the shop's currency (after discounts, before shipping and tax). */
export function orderSubtotal(payload: OrderPayload): { cents: number; currency: string } | null {
  const shopMoney = payload.current_subtotal_price_set?.shop_money;
  const amount = shopMoney?.amount ?? payload.current_subtotal_price;
  const currency = shopMoney?.currency_code ?? payload.currency;
  if (!amount || !currency) return null;
  const cents = decimalToMinor(amount, currency);
  return cents === null ? null : { cents, currency };
}

async function shopRow(tx: Tx, domain: string): Promise<Shop | null> {
  return tx.shop.findUnique({ where: { domain } });
}

export async function handleOrderCreated(
  delivery: Delivery,
  payload: OrderPayload,
  admin: AdminClient | null,
): Promise<WebhookOutcome> {
  const touched = { shop: null as Shop | null, employeeId: null as string | null };
  const outcome = await processOnce(delivery, async (tx) => {
    const shop = await shopRow(tx, delivery.shop);
    touched.shop = shop;
    const customerId = customerGid(payload.customer?.admin_graphql_api_id ?? payload.customer?.id);
    const order = orderGid(payload);
    if (!shop || !customerId || !order) return 'ignored';

    const employee = await tx.employee.findUnique({
      where: { shopDomain_customerId: { shopDomain: shop.domain, customerId } },
      include: { group: true },
    });
    if (!employee?.group || employee.status !== 'ACTIVE') return 'ignored';

    const subtotal = orderSubtotal(payload);
    if (!subtotal || subtotal.cents <= 0) return 'ignored';
    if (subtotal.currency !== shop.currency) {
      await audit(tx, shop.domain, {
        actor: `webhook:${delivery.topic}`,
        action: 'order.skipped',
        subjectType: 'order',
        subjectId: order,
        summary: `Order ${payload.name ?? order} is in ${subtotal.currency}, not ${shop.currency}; it was not counted`,
      });
      return 'processed';
    }

    const placedAt = payload.created_at ? new Date(payload.created_at) : new Date();
    const window = periodWindowAt(
      Number.isNaN(placedAt.getTime()) ? new Date() : placedAt,
      shop.timezone,
      employee.group.period,
    );
    await tx.ledgerEntry.create({
      data: {
        shopDomain: shop.domain,
        employeeId: employee.id,
        periodKey: window.key,
        kind: 'SPEND',
        amountCents: -subtotal.cents,
        currency: subtotal.currency,
        orderId: order,
        orderName: payload.name ?? null,
        actor: `webhook:${delivery.topic}`,
        idempotencyKey: `spend:${order}`,
      },
    });
    await audit(tx, shop.domain, {
      actor: `webhook:${delivery.topic}`,
      action: 'order.recorded',
      subjectType: 'employee',
      subjectId: employee.id,
      summary: `Order ${payload.name ?? order} used ${formatMinorPlain(subtotal.cents, subtotal.currency)} of ${employee.email ?? 'an employee'}'s ${window.key} allowance`,
      detail: { orderId: order, amountCents: subtotal.cents, periodKey: window.key },
    });
    touched.employeeId = employee.id;
    return 'processed';
  });
  if (touched.shop && touched.employeeId) await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
  return outcome;
}

export async function handleOrderCancelled(
  delivery: Delivery,
  payload: OrderPayload,
  admin: AdminClient | null,
): Promise<WebhookOutcome> {
  const touched = { shop: null as Shop | null, employeeId: null as string | null };
  const outcome = await processOnce(delivery, async (tx) => {
    const shop = await shopRow(tx, delivery.shop);
    touched.shop = shop;
    const order = orderGid(payload);
    if (!shop || !order) return 'ignored';
    const spend = await tx.ledgerEntry.findUnique({
      where: { shopDomain_idempotencyKey: { shopDomain: shop.domain, idempotencyKey: `spend:${order}` } },
      include: { employee: true },
    });
    if (!spend) return 'ignored';
    // Gives the amount back to the period the order was placed in.
    await tx.ledgerEntry.create({
      data: {
        shopDomain: shop.domain,
        employeeId: spend.employeeId,
        periodKey: spend.periodKey,
        kind: 'REFUND',
        amountCents: -spend.amountCents,
        currency: spend.currency,
        orderId: order,
        orderName: spend.orderName,
        actor: `webhook:${delivery.topic}`,
        idempotencyKey: `refund:${order}`,
      },
    });
    await audit(tx, shop.domain, {
      actor: `webhook:${delivery.topic}`,
      action: 'order.cancelled',
      subjectType: 'employee',
      subjectId: spend.employeeId,
      summary: `Order ${spend.orderName ?? order} was cancelled; ${formatMinorPlain(-spend.amountCents, spend.currency)} went back to ${spend.employee.email ?? 'the employee'}'s ${spend.periodKey} allowance`,
    });
    touched.employeeId = spend.employeeId;
    return 'processed';
  });
  if (touched.shop && touched.employeeId) await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
  return outcome;
}

// customers/update

export interface CustomerPayload {
  id?: number | string;
  admin_graphql_api_id?: string;
  email?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  tags?: string | null;
  updated_at?: string;
}

export function parseTags(tags: string | null | undefined): string[] {
  return [...new Set((tags ?? '').split(',').map(normalizeTag).filter(Boolean))];
}

/**
 * Re-reads the customer's tags: the first group (by priority) whose tag they carry becomes their group.
 * Tagging a customer "staff" in the Shopify admin is enough to add them; removing the tag removes access.
 */
export async function handleCustomerUpdated(
  delivery: Delivery,
  payload: CustomerPayload,
  admin: AdminClient | null,
): Promise<WebhookOutcome> {
  const touched = { shop: null as Shop | null, employeeId: null as string | null };
  const outcome = await processOnce(delivery, async (tx) => {
    const shop = await shopRow(tx, delivery.shop);
    touched.shop = shop;
    const customerId = customerGid(payload.admin_graphql_api_id ?? payload.id);
    if (!shop || !customerId) return 'ignored';

    const tags = parseTags(payload.tags);
    const updatedAt = payload.updated_at ? new Date(payload.updated_at) : null;
    const email = payload.email?.trim().toLowerCase() || null;
    const groups = await tx.group.findMany({
      where: { shopDomain: shop.domain },
      orderBy: [{ priority: 'asc' }, { name: 'asc' }],
    });
    const group = groups.find((candidate) => tags.includes(candidate.customerTag)) ?? null;

    let employee = await tx.employee.findUnique({
      where: { shopDomain_customerId: { shopDomain: shop.domain, customerId } },
      include: { group: true },
    });
    // An employee imported before their customer account existed is linked by email.
    if (!employee && email) {
      const byEmail = await tx.employee.findUnique({
        where: { shopDomain_email: { shopDomain: shop.domain, email } },
        include: { group: true },
      });
      if (byEmail && !byEmail.customerId) employee = byEmail;
    }
    if (!employee && !group) return 'ignored';
    if (employee?.status === 'REDACTED') return 'ignored';
    // Deliveries can arrive out of order; never let an older update overwrite a newer one.
    if (employee?.customerUpdatedAt && updatedAt && updatedAt <= employee.customerUpdatedAt) return 'ignored';

    const status = group ? 'ACTIVE' : 'INACTIVE';
    const actor = `webhook:${delivery.topic}`;
    if (!employee) {
      const created = await tx.employee.create({
        data: {
          shopDomain: shop.domain,
          customerId,
          email,
          firstName: payload.first_name ?? null,
          lastName: payload.last_name ?? null,
          tags,
          groupId: group?.id ?? null,
          status,
          customerUpdatedAt: updatedAt,
        },
      });
      await audit(tx, shop.domain, {
        actor,
        action: 'employee.added_by_tag',
        subjectType: 'employee',
        subjectId: created.id,
        summary: `${email ?? customerId} was tagged "${group?.customerTag ?? ''}" in Shopify and joined ${group?.name ?? 'a group'}`,
      });
      touched.employeeId = created.id;
      return 'processed';
    }

    // Keep the employee's group while it is still among their tags; otherwise take the best match.
    const keepGroup = employee.group && tags.includes(employee.group.customerTag) ? employee.group : group;
    const nextStatus = keepGroup ? 'ACTIVE' : 'INACTIVE';
    await tx.employee.update({
      where: { id: employee.id },
      data: {
        customerId,
        tags,
        email: email ?? employee.email,
        firstName: payload.first_name ?? employee.firstName,
        lastName: payload.last_name ?? employee.lastName,
        groupId: keepGroup?.id ?? employee.groupId,
        status: nextStatus,
        customerUpdatedAt: updatedAt ?? employee.customerUpdatedAt,
      },
    });
    if (keepGroup?.id !== employee.groupId || nextStatus !== employee.status) {
      await audit(tx, shop.domain, {
        actor,
        action: nextStatus === 'ACTIVE' ? 'employee.group_changed' : 'employee.access_lost',
        subjectType: 'employee',
        subjectId: employee.id,
        summary:
          nextStatus === 'ACTIVE'
            ? `${employee.email ?? customerId} is now in ${keepGroup?.name ?? ''} (tags changed in Shopify)`
            : `${employee.email ?? customerId} no longer has a group tag in Shopify and lost access`,
        detail: { tags },
      });
    }
    touched.employeeId = employee.id;
    return 'processed';
  });
  if (touched.shop && touched.employeeId) await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
  return outcome;
}

// app/uninstalled

export async function handleAppUninstalled(delivery: Delivery): Promise<WebhookOutcome> {
  return processOnce(delivery, async (tx) => {
    await tx.session.deleteMany({ where: { shop: delivery.shop } });
    // Shopify removes the app's validation with the app. Data stays until shop/redact (48 hours later),
    // so a quick reinstall keeps the store's setup.
    const updated = await tx.shop.updateMany({
      where: { domain: delivery.shop },
      data: { uninstalledAt: new Date(), validationId: null, validationEnabled: false },
    });
    return updated.count > 0 ? 'processed' : 'ignored';
  });
}
