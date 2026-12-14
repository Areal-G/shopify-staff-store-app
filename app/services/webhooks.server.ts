// What each webhook does. The routes in app/routes/webhooks.*.tsx verify the HMAC (authenticate.webhook)
// and call these. Every handler runs inside processOnce: the delivery is recorded in the same transaction as
// its effect, so Shopify's retries and duplicate deliveries change nothing the second time.

import { Prisma, type Shop } from '@prisma/client';
import prisma from '../db.server';
import { decimalToMinor, formatMinorPlain } from '../../shared/money';
import { periodLabel } from '../../shared/periods';
import { normalizeTag } from '../lib/function-config-builder';
import { periodWindowAt } from '../lib/time-zones';
import type { AdminClient } from './admin-client.server';
import { balanceFor, pushSnapshotsQuietly } from './allowances.server';
import { lowBalanceEmail, queueEmail } from './email.server';
import { isLowBalance } from '../lib/allowance';
import { personName } from '../lib/format';
import { audit } from './audit.server';
import { bumpConfigVersion, pushFunctionConfigQuietly } from './sync.server';
import { isValidTimeZone } from '../lib/time-zones';
import { GROUP_ORDER, groupForTags, reassignEmployees, redactedCustomerMarker } from './membership.server';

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
  line_items?: { quantity?: number; product_id?: number | string | null; title?: string }[];
}

/** Items in the order, for the history ("2 items"). */
export function orderItemCount(payload: OrderPayload): number | null {
  if (!Array.isArray(payload.line_items)) return null;
  return payload.line_items.reduce(
    (sum, line) => sum + (Number.isSafeInteger(line.quantity) ? (line.quantity ?? 0) : 0),
    0,
  );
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
  const touched = { shop: null as Shop | null, employeeId: null as string | null, subtotalCents: 0 };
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
      shop.quarterStartMonth,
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
        itemCount: orderItemCount(payload),
        actor: `webhook:${delivery.topic}`,
        idempotencyKey: `spend:${order}`,
        createdAt: Number.isNaN(placedAt.getTime()) ? undefined : placedAt,
      },
    });
    await audit(tx, shop.domain, {
      actor: `webhook:${delivery.topic}`,
      action: 'order.recorded',
      subjectType: 'employee',
      subjectId: employee.id,
      summary:
        employee.group.allowanceCents === null
          ? `Order ${payload.name ?? order} (${formatMinorPlain(subtotal.cents, subtotal.currency)}) by ${personName(employee)} counted for ${periodLabel(window.key, employee.group.period)}`
          : `Order ${payload.name ?? order} used ${formatMinorPlain(subtotal.cents, subtotal.currency)} of ${personName(employee)}'s ${periodLabel(window.key, employee.group.period)} allowance`,
      detail: { orderId: order, amountCents: subtotal.cents, periodKey: window.key },
    });
    touched.employeeId = employee.id;
    touched.subtotalCents = subtotal.cents;
    return 'processed';
  });
  if (touched.shop && touched.employeeId) {
    await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
    await afterOrder(touched.shop, touched.employeeId, payload, touched.subtotalCents);
  }
  return outcome;
}

/**
 * After an order is counted: log the rules it broke (orders go through in Warn only mode, and orders from
 * the admin or POS skip checkout's rules), and queue the low-balance email once per period.
 */
async function afterOrder(shop: Shop, employeeId: string, payload: OrderPayload, subtotalCents: number) {
  try {
    const employee = await prisma.employee.findUnique({ where: { id: employeeId }, include: { group: true } });
    const group = employee?.group;
    // A paused group has no limits to break and no allowance to run low.
    if (!employee || !group?.enabled) return;
    const balance = await balanceFor(shop, employee);
    const money = (cents: number) => formatMinorPlain(cents, shop.currency);
    const broken: string[] = [];
    if (group.maxOrderValueCents !== null && subtotalCents > group.maxOrderValueCents) {
      broken.push(`over the ${money(group.maxOrderValueCents)} order cap`);
    }
    if (group.maxQuantityPerProduct !== null) {
      const perProduct = new Map<string, { title: string; quantity: number }>();
      for (const line of payload.line_items ?? []) {
        if (line.product_id === null || line.product_id === undefined) continue;
        const key = String(line.product_id);
        const entry = perProduct.get(key) ?? { title: line.title ?? 'a product', quantity: 0 };
        entry.quantity += Number.isSafeInteger(line.quantity) ? (line.quantity ?? 0) : 0;
        perProduct.set(key, entry);
      }
      for (const { title, quantity } of perProduct.values()) {
        if (quantity > group.maxQuantityPerProduct) {
          broken.push(`${String(quantity)} of ${title}, over the limit of ${String(group.maxQuantityPerProduct)}`);
        }
      }
    }
    if (group.maxOrdersPerPeriod !== null && balance && balance.orders > group.maxOrdersPerPeriod) {
      broken.push(`order ${String(balance.orders)} of ${String(group.maxOrdersPerPeriod)} this period`);
    }
    const tracked = group.allowanceCents !== null && !group.issueStoreCredit;
    const remaining = balance?.summary.remainingCents ?? null;
    if (tracked && remaining !== null && remaining < 0) {
      broken.push(`${money(-remaining)} over the allowance`);
    }
    if (broken.length) {
      const mode = shop.enforcementMode === 'WARN' ? 'Warn only let it through' : 'it did not go through checkout';
      await audit(prisma, shop.domain, {
        actor: 'checkout',
        action: 'checkout.let_through',
        subjectType: 'employee',
        subjectId: employee.id,
        summary: `Order ${payload.name ?? ''} by ${personName(employee)} broke a ${group.name} rule (${mode}): ${broken.join('; ')}`,
        detail: { order: payload.name ?? null, broken, mode: shop.enforcementMode },
      });
    }
    if (shop.lowBalanceEmail && balance && tracked && isLowBalance(balance.summary)) {
      await queueEmail(
        shop,
        employee,
        'LOW_BALANCE',
        `low:${employee.id}:${balance.periodKey}`,
        lowBalanceEmail(
          employee.firstName ?? personName(employee),
          balance.summary.remainingCents ?? 0,
          shop.currency,
          shop.name || 'the staff store',
        ),
      );
    }
  } catch (error) {
    console.error('[orders] could not check the order against the rules', error instanceof Error ? error.name : error);
  }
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
      summary: `Order ${spend.orderName ?? order} cancelled: ${formatMinorPlain(-spend.amountCents, spend.currency)} back to ${personName(spend.employee)}`,
      detail: { orderId: order, amountCents: -spend.amountCents, periodKey: spend.periodKey },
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
  verified_email?: boolean;
  updated_at?: string;
}

export function parseTags(tags: string | null | undefined): string[] {
  return [...new Set((tags ?? '').split(',').map(normalizeTag).filter(Boolean))];
}

/**
 * customers/create and customers/update. Stores the customer's tags; the first group (by priority) whose tag
 * they carry becomes their group, the same choice the Function makes at checkout. Tagging a customer
 * "staff" in the Shopify admin is enough to add them; removing the tag removes access.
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
    const redacted = await tx.employee.findUnique({
      where: { shopDomain_customerId: { shopDomain: shop.domain, customerId: redactedCustomerMarker(customerId) } },
    });
    if (redacted) return 'ignored';

    const tags = parseTags(payload.tags);
    const updatedAt = payload.updated_at ? new Date(payload.updated_at) : null;
    const email = payload.email?.trim().toLowerCase() || null;
    const groups = await tx.group.findMany({ where: { shopDomain: shop.domain }, orderBy: GROUP_ORDER });
    const group = groupForTags(groups, tags);

    let employee = await tx.employee.findUnique({
      where: { shopDomain_customerId: { shopDomain: shop.domain, customerId } },
    });
    // An employee imported before their customer account existed is linked by email, but only once the
    // customer has confirmed the address: anyone can sign up on the storefront with someone else's email.
    const owner = email
      ? await tx.employee.findUnique({ where: { shopDomain_email: { shopDomain: shop.domain, email } } })
      : null;
    if (!employee && owner && !owner.customerId && payload.verified_email === true) employee = owner;
    if (!employee && !group) return 'ignored';
    // Deliveries can arrive out of order; never let an older update overwrite a newer one.
    if (employee?.customerUpdatedAt && updatedAt && updatedAt <= employee.customerUpdatedAt) return 'ignored';

    // An email that belongs to another employee stays with them.
    const emailFree = !owner || owner.id === employee?.id;
    const actor = `webhook:${delivery.topic}`;
    if (!employee) {
      const created = await tx.employee.create({
        data: {
          shopDomain: shop.domain,
          customerId,
          email: emailFree ? email : null,
          firstName: payload.first_name ?? null,
          lastName: payload.last_name ?? null,
          tags,
          groupId: group?.id ?? null,
          joinedGroupAt: new Date(),
          status: 'ACTIVE',
          customerUpdatedAt: updatedAt,
        },
      });
      await audit(tx, shop.domain, {
        actor,
        action: 'employee.added_by_tag',
        subjectType: 'employee',
        subjectId: created.id,
        summary: `${personName(created)} joined ${group?.name ?? 'a group'} because their customer got the tag ${group?.customerTag ?? ''}`,
      });
      touched.employeeId = created.id;
      return 'processed';
    }

    await tx.employee.update({
      where: { id: employee.id },
      data: {
        customerId,
        tags,
        email: email && emailFree ? email : employee.email,
        firstName: payload.first_name ?? employee.firstName,
        lastName: payload.last_name ?? employee.lastName,
        customerUpdatedAt: updatedAt ?? employee.customerUpdatedAt,
      },
    });
    await reassignEmployees(tx, shop.domain, actor, [employee.id]);
    touched.employeeId = employee.id;
    return 'processed';
  });
  if (touched.shop && touched.employeeId) await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
  return outcome;
}

// shop/update

export interface ShopPayload {
  currency?: string;
  iana_timezone?: string;
}

/**
 * The shop's currency and time zone feed every amount and period. When the store changes either, the rules
 * and every balance are sent to Shopify again so checkout and the app keep agreeing.
 */
export async function handleShopUpdated(
  delivery: Delivery,
  payload: ShopPayload,
  admin: AdminClient | null,
): Promise<WebhookOutcome> {
  let changed: Shop | null = null;
  const outcome = await processOnce(delivery, async (tx) => {
    const shop = await shopRow(tx, delivery.shop);
    if (!shop) return 'ignored';
    const currency = payload.currency && /^[A-Z]{3}$/.test(payload.currency) ? payload.currency : shop.currency;
    const timezone =
      payload.iana_timezone && isValidTimeZone(payload.iana_timezone) ? payload.iana_timezone : shop.timezone;
    if (currency === shop.currency && timezone === shop.timezone) return 'ignored';
    changed = await tx.shop.update({ where: { domain: shop.domain }, data: { currency, timezone } });
    await bumpConfigVersion(shop.domain, tx);
    await audit(tx, shop.domain, {
      actor: `webhook:${delivery.topic}`,
      action: 'shop.updated',
      subjectType: 'shop',
      summary: `The store's settings changed in Shopify: currency ${currency}, time zone ${timezone}`,
      detail: { before: { currency: shop.currency, timezone: shop.timezone }, after: { currency, timezone } },
    });
    return 'processed';
  });
  const updated = changed as Shop | null;
  if (updated && admin) {
    await pushFunctionConfigQuietly(updated, admin);
    await pushSnapshotsQuietly(updated, admin, {});
  }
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
