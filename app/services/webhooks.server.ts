// What each webhook does. The routes in app/routes/webhooks.*.tsx verify the HMAC (authenticate.webhook)
// and call these. Every handler runs inside processOnce: the delivery is recorded in the same transaction as
// its effect, so Shopify's retries and duplicate deliveries change nothing the second time.

import { Prisma, type Shop } from '@prisma/client';
import { isUniqueViolation } from './unique-violation.server';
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
import { cancelKey, refundKey, spendKey } from '../lib/ledger-keys';
import { breachPhrase, checkPaidCart, type PayloadLine } from './rule-check.server';
import { currentMode } from './settings.server';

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
  if (!isUniqueViolation(error)) return false;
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
  customer?: { id?: number | string; admin_graphql_api_id?: string; tags?: string | null } | null;
  line_items?: PayloadLine[];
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
  const touched: {
    shop: Shop | null;
    employeeId: string | null;
    /** Minor units the order took from the allowance, once it is in the ledger. */
    counted: number | null;
    subtotal: { cents: number; currency: string } | null;
  } = { shop: null, employeeId: null, counted: null, subtotal: null };
  const outcome = await processOnce(delivery, async (tx) => {
    const shop = await shopRow(tx, delivery.shop);
    touched.shop = shop;
    touched.subtotal = orderSubtotal(payload);
    const customerId = customerGid(payload.customer?.admin_graphql_api_id ?? payload.customer?.id);
    const order = orderGid(payload);
    if (!shop || !order) return 'ignored';

    const employee = customerId
      ? await tx.employee.findUnique({
          where: { shopDomain_customerId: { shopDomain: shop.domain, customerId } },
          include: { group: true },
        })
      : null;
    touched.employeeId = employee?.id ?? null;
    if (!employee?.group || employee.status !== 'ACTIVE') return 'ignored';

    const subtotal = touched.subtotal;
    if (!subtotal || subtotal.cents < 0) return 'ignored';
    // Free orders and orders in another currency still count as orders (the orders-per-period limit), but
    // only an order in the shop's currency can be taken from the allowance.
    const sameCurrency = subtotal.currency === shop.currency;
    const amountCents = sameCurrency ? subtotal.cents : 0;

    const placedAt = payload.created_at ? new Date(payload.created_at) : new Date();
    const window = periodWindowAt(
      Number.isNaN(placedAt.getTime()) ? new Date() : placedAt,
      shop.timezone,
      employee.group.period,
      shop.quarterStartMonth,
    );
    const name = payload.name ?? order;
    const period = periodLabel(window.key, employee.group.period);
    await tx.ledgerEntry.create({
      data: {
        shopDomain: shop.domain,
        employeeId: employee.id,
        periodKey: window.key,
        kind: 'SPEND',
        amountCents: -amountCents,
        currency: shop.currency,
        orderId: order,
        orderName: payload.name ?? null,
        itemCount: orderItemCount(payload),
        note: sameCurrency ? null : `Paid in ${subtotal.currency}: counted as an order, not against the allowance`,
        actor: `webhook:${delivery.topic}`,
        idempotencyKey: spendKey(order),
        createdAt: Number.isNaN(placedAt.getTime()) ? undefined : placedAt,
      },
    });
    await audit(tx, shop.domain, {
      actor: `webhook:${delivery.topic}`,
      action: 'order.recorded',
      subjectType: 'employee',
      subjectId: employee.id,
      summary: !sameCurrency
        ? `Order ${name} is in ${subtotal.currency}, not ${shop.currency}: counted as an order for ${period}, not against the allowance`
        : employee.group.allowanceCents === null
          ? `Order ${name} (${formatMinorPlain(amountCents, shop.currency)}) by ${personName(employee)} counted for ${period}`
          : `Order ${name} used ${formatMinorPlain(amountCents, shop.currency)} of ${personName(employee)}'s ${period} allowance`,
      detail: { orderId: order, amountCents, periodKey: window.key },
    });
    touched.counted = amountCents;
    return 'processed';
  });
  if (outcome === 'duplicate' || !touched.shop || !touched.subtotal) return outcome;
  if (touched.counted !== null && touched.employeeId) {
    await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
  }
  await afterOrder(touched.shop, admin, payload, {
    subtotalCents: touched.subtotal.cents,
    currency: touched.subtotal.currency,
    employeeId: touched.employeeId,
    counted: touched.counted,
  });
  return outcome;
}

/** Why an order that broke a rule was not stopped, for the audit log. */
function whyNotStopped(shop: Shop): string {
  const mode = currentMode(shop);
  switch (mode) {
    case 'WARN':
      return 'Warn only let it through';
    case 'OFF':
      return 'checkout rules were off';
    case 'BLOCK':
      return 'it did not go through checkout';
  }
}

/**
 * After an order: log the rules it broke, checked by the same engine checkout runs (orders go through in
 * Warn only mode and with checkout rules off, and orders from the admin or POS skip checkout), and queue
 * the low-balance email once per period.
 */
async function afterOrder(
  shop: Shop,
  admin: AdminClient | null,
  payload: OrderPayload,
  order: { subtotalCents: number; currency: string; employeeId: string | null; counted: number | null },
) {
  try {
    const employee = order.employeeId
      ? await prisma.employee.findUnique({ where: { id: order.employeeId }, include: { group: true } })
      : null;
    const placedAt = payload.created_at ? new Date(payload.created_at) : new Date();
    const check = await checkPaidCart(shop, admin, {
      lines: payload.line_items ?? [],
      subtotalCents: order.subtotalCents,
      currency: order.currency,
      at: Number.isNaN(placedAt.getTime()) ? new Date() : placedAt,
      customerTags: payload.customer ? parseTags(payload.customer.tags) : null,
      employee,
      alreadyCounted: order.counted === null ? undefined : { cents: order.counted },
    });
    if (check?.problems.length) {
      const broken = check.problems.map((problem) => breachPhrase(problem, check, order.currency));
      const name = payload.name ?? '';
      const member = employee?.status === 'ACTIVE' && employee.group ? { employee, group: employee.group } : null;
      await audit(prisma, shop.domain, {
        actor: 'checkout',
        action: 'checkout.let_through',
        subjectType: employee ? 'employee' : 'order',
        subjectId: employee?.id ?? orderGid(payload),
        summary: member
          ? `Order ${name} by ${personName(member.employee)} broke a ${member.group.name} rule (${whyNotStopped(shop)}): ${broken.join('; ')}`
          : `Order ${name} by a customer outside the groups broke an access rule (${whyNotStopped(shop)}): ${broken.join('; ')}`,
        detail: {
          order: payload.name ?? null,
          broken,
          kinds: check.problems.map((problem) => problem.kind),
          mode: currentMode(shop),
          collectionsRead: check.collectionsRead,
        },
      });
    }
    const group = employee?.group;
    if (!employee || !group?.enabled || order.counted === null) return;
    const balance = await balanceFor(shop, employee);
    const tracked = group.allowanceCents !== null && !group.issueStoreCredit;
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

// checkouts/update

export interface CheckoutPayload {
  token?: string;
  customer?: { id?: number | string; admin_graphql_api_id?: string; tags?: string | null } | null;
  line_items?: PayloadLine[];
  subtotal_price?: string;
  currency?: string;
  presentment_currency?: string;
  updated_at?: string;
  completed_at?: string | null;
}

/**
 * checkouts/update: the Function cannot tell the app what it stopped, but Shopify sends the checkout. It is
 * checked with the same engine, and each rule it breaks is logged once per checkout as "stopped" (Block
 * mode only: in Warn only checkout lets it through, and the order is logged when it is placed).
 */
export async function handleCheckoutUpdated(
  delivery: Delivery,
  payload: CheckoutPayload,
  admin: AdminClient | null,
): Promise<WebhookOutcome> {
  const outcome = await processOnce(delivery, () => Promise.resolve('processed' as const));
  if (outcome === 'duplicate') return outcome;
  const shop = await prisma.shop.findUnique({ where: { domain: delivery.shop } });
  const token = payload.token;
  const currency = payload.presentment_currency ?? payload.currency;
  const subtotalCents = currency && payload.subtotal_price ? decimalToMinor(payload.subtotal_price, currency) : null;
  if (!shop || !token || !currency || subtotalCents === null || payload.completed_at) return 'ignored';
  if (currentMode(shop) !== 'BLOCK') return 'ignored';
  const customerId = customerGid(payload.customer?.admin_graphql_api_id ?? payload.customer?.id);
  const employee = customerId
    ? await prisma.employee.findUnique({
        where: { shopDomain_customerId: { shopDomain: shop.domain, customerId } },
        include: { group: true },
      })
    : null;
  const updatedAt = payload.updated_at ? new Date(payload.updated_at) : new Date();
  const check = await checkPaidCart(shop, admin, {
    lines: payload.line_items ?? [],
    subtotalCents,
    currency,
    at: Number.isNaN(updatedAt.getTime()) ? new Date() : updatedAt,
    customerTags: payload.customer ? parseTags(payload.customer.tags) : null,
    employee,
  });
  if (!check?.problems.length) return 'ignored';
  const who = employee
    ? personName(employee)
    : payload.customer
      ? 'a signed-in customer without a group tag'
      : 'a shopper who was not signed in';
  for (const problem of check.problems) {
    const subject = problem.ruleId
      ? { subjectType: 'rule' as const, subjectId: problem.ruleId }
      : employee
        ? { subjectType: 'employee' as const, subjectId: employee.id }
        : null;
    if (!subject) continue;
    // A shopper who keeps editing the same checkout is counted once per rule.
    const seen = await prisma.auditEvent.findFirst({
      where: {
        shopDomain: shop.domain,
        action: 'checkout.stopped',
        ...subject,
        detail: { path: ['checkout'], equals: token },
      },
    });
    if (seen) continue;
    await audit(prisma, shop.domain, {
      actor: 'checkout',
      action: 'checkout.stopped',
      ...subject,
      summary: `Checkout stopped a cart for ${who}: ${breachPhrase(problem, check, currency)}`,
      // An event filed under a rule that names a person carries their id, so an erasure request finds it.
      detail: { kind: problem.kind, ruleId: problem.ruleId ?? null, checkout: token, employeeId: employee?.id ?? null },
    });
  }
  return 'processed';
}

/**
 * Gives money back to the period the order was placed in, never more than the order took: a cancellation
 * with a refund sends both orders/cancelled and refunds/create, in either order. The order's spend row is
 * locked while the amount is worked out, so two of them at once cannot both give the same money back.
 */
async function giveBack(
  tx: Tx,
  shop: Shop,
  delivery: Delivery,
  order: string,
  wanted: number | 'rest',
  key: string,
  summary: (amount: string, who: string, orderName: string) => string,
): Promise<string | null> {
  const spend = await tx.ledgerEntry.findUnique({
    where: { shopDomain_idempotencyKey: { shopDomain: shop.domain, idempotencyKey: spendKey(order) } },
    include: { employee: true },
  });
  if (!spend) return null;
  await tx.$queryRaw`SELECT id FROM "LedgerEntry" WHERE id = ${spend.id} FOR UPDATE`;
  const given = await tx.ledgerEntry.aggregate({
    where: { shopDomain: shop.domain, orderId: order, kind: 'REFUND' },
    _sum: { amountCents: true },
  });
  const left = -spend.amountCents - (given._sum.amountCents ?? 0);
  const amount = Math.max(0, Math.min(left, wanted === 'rest' ? left : wanted));
  // A refund with nothing left to give back changes nothing; a cancellation is still recorded (the order
  // no longer counts toward the orders limit).
  if (amount === 0 && wanted !== 'rest') return null;
  await tx.ledgerEntry.create({
    data: {
      shopDomain: shop.domain,
      employeeId: spend.employeeId,
      periodKey: spend.periodKey,
      kind: 'REFUND',
      amountCents: amount,
      currency: spend.currency,
      orderId: order,
      orderName: spend.orderName,
      actor: `webhook:${delivery.topic}`,
      idempotencyKey: key,
    },
  });
  const counted = shop.countRefunds ? '' : ' (not given back: refunds are not counted)';
  await audit(tx, shop.domain, {
    actor: `webhook:${delivery.topic}`,
    action: wanted === 'rest' ? 'order.cancelled' : 'order.refunded',
    subjectType: 'employee',
    subjectId: spend.employeeId,
    summary:
      summary(formatMinorPlain(amount, spend.currency), personName(spend.employee), spend.orderName ?? order) + counted,
    detail: { orderId: order, amountCents: amount, periodKey: spend.periodKey },
  });
  return spend.employeeId;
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
    touched.employeeId = await giveBack(
      tx,
      shop,
      delivery,
      order,
      'rest',
      cancelKey(order),
      (amount, who, name) => `Order ${name} cancelled: ${amount} back to ${who}`,
    );
    return touched.employeeId ? 'processed' : 'ignored';
  });
  if (touched.shop && touched.employeeId) await pushSnapshotsQuietly(touched.shop, admin, { id: touched.employeeId });
  return outcome;
}

// refunds/create

export interface RefundPayload {
  id?: number | string;
  order_id?: number | string;
  refund_line_items?: {
    subtotal?: string;
    subtotal_set?: { shop_money?: { amount?: string; currency_code?: string } };
  }[];
}

/**
 * refunds/create: a refund of part of an order (a returned item) gives that part back to the allowance,
 * when the store counts refunds. Only the items' subtotal counts, matching what the order took.
 */
export async function handleRefundCreated(
  delivery: Delivery,
  payload: RefundPayload,
  admin: AdminClient | null,
): Promise<WebhookOutcome> {
  const touched = { shop: null as Shop | null, employeeId: null as string | null };
  const outcome = await processOnce(delivery, async (tx) => {
    const shop = await shopRow(tx, delivery.shop);
    touched.shop = shop;
    const order = orderGid({ id: payload.order_id });
    if (!shop || !order || payload.id === undefined) return 'ignored';
    let cents = 0;
    for (const line of payload.refund_line_items ?? []) {
      const money = line.subtotal_set?.shop_money;
      if (money?.currency_code && money.currency_code !== shop.currency) return 'ignored';
      const value = decimalToMinor(money?.amount ?? line.subtotal ?? '0', shop.currency);
      if (value === null) return 'ignored';
      cents += value;
    }
    if (cents <= 0) return 'ignored';
    touched.employeeId = await giveBack(
      tx,
      shop,
      delivery,
      order,
      cents,
      refundKey(order, String(payload.id)),
      (amount, who, name) => `Order ${name} partly refunded: ${amount} back to ${who}`,
    );
    return touched.employeeId ? 'processed' : 'ignored';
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
