// What the theme blocks show a signed-in shopper: their allowance on the account page, what the bag will
// take from it, and whether a product's Add to cart is hidden from them. Read through the app proxy.

import type { Group, LedgerEntry, Shop } from '@prisma/client';
import prisma from '../db.server';
import { findProblems } from '../../extensions/staff-store-validation/src/engine';
import { balanceTone, balanceTotal, netSpent, type AllowanceSummary } from '../lib/allowance';
import { date, money, plural } from '../lib/format';
import { isCancellation } from '../lib/ledger-keys';
import { ruleCollectionTitles } from '../lib/rule-collections';
import type { Period } from '../../shared/periods';
import { balanceFor } from './allowances.server';
import { PERIOD_THIS } from './overview.server';
import { currentMode } from './settings.server';
import { currentFunctionConfig } from './sync.server';
import type {
  BagCheck,
  ProductAccess,
  StorefrontAllowance,
  StorefrontBalance,
  StorefrontHistoryLine,
  StorefrontPerk,
} from '../../shared/storefront';

/** How many history lines the account block lists. */
export const HISTORY_LINES = 5;

/** The account block's data for a customer, or { show: false } when there is nothing to show them. */
export async function storefrontAllowance(
  shop: Shop,
  customerId: string,
  now = new Date(),
): Promise<StorefrontAllowance> {
  if (!shop.accountBlockEnabled) return { show: false };
  const employee = await prisma.employee.findFirst({
    where: { shopDomain: shop.domain, customerId, status: 'ACTIVE', group: { enabled: true } },
    include: { group: true },
  });
  if (!employee?.group) return { show: false };
  const group = employee.group;
  const [balance, entries, unlocked] = await Promise.all([
    balanceFor(shop, employee, now),
    prisma.ledgerEntry.findMany({
      where: {
        shopDomain: shop.domain,
        employeeId: employee.id,
        // Refunds the store does not count gave nothing back, so they are not listed as money added.
        ...(shop.countRefunds ? {} : { kind: { not: 'REFUND' } }),
        // Store credit only shows once Shopify confirmed it: a failed or unanswered call added nothing.
        OR: [{ storeCreditStatus: null }, { storeCreditStatus: 'ISSUED' }],
      },
      orderBy: { createdAt: 'desc' },
      take: HISTORY_LINES,
    }),
    unlockedCollections(shop, group),
  ]);
  return {
    show: true,
    group: group.name,
    period: PERIOD_THIS[group.period],
    resets: balance && group.period !== 'NEVER' ? `Resets ${date(balance.window.end, shop.timezone)}` : null,
    balance: balance ? balanceView(balance.summary, shop.currency, group.issueStoreCredit) : null,
    perks: [...limitPerks(group, shop.currency), ...unlocked],
    history: entries.map((entry) => historyLine(entry, shop)),
  };
}

function balanceView(summary: AllowanceSummary, currency: string, storeCredit: boolean): StorefrontBalance | null {
  const total = balanceTotal(summary);
  if (total === null || summary.remainingCents === null) return null;
  const used = netSpent(summary);
  // Store credit has no cap at checkout (the rest is paid by card), so it is never low or over.
  const tone = storeCredit ? 'ok' : balanceTone(summary.remainingCents, total);
  return {
    left: money(Math.max(0, summary.remainingCents), currency),
    leftCents: summary.remainingCents,
    used: money(used, currency),
    total: money(total, currency),
    usedPercent: total > 0 ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : 0,
    tone: tone === 'none' ? 'ok' : tone,
    storeCredit,
  };
}

const ORDERS_PER: Record<Period, string> = {
  MONTH: 'a month',
  QUARTER: 'a quarter',
  YEAR: 'a year',
  NEVER: 'in total',
};

function limitPerks(group: Group, currency: string): StorefrontPerk[] {
  const perks: StorefrontPerk[] = [];
  if (group.maxQuantityPerProduct !== null) {
    perks.push({ kind: 'limit', text: `Up to ${String(group.maxQuantityPerProduct)} of each item` });
  }
  if (group.maxOrderValueCents !== null) {
    perks.push({ kind: 'limit', text: `Orders up to ${money(group.maxOrderValueCents, currency)}` });
  }
  if (group.maxOrdersPerPeriod !== null) {
    perks.push({ kind: 'limit', text: `${plural(group.maxOrdersPerPeriod, 'order')} ${ORDERS_PER[group.period]}` });
  }
  return perks;
}

async function unlockedCollections(shop: Shop, group: Group): Promise<StorefrontPerk[]> {
  const rules = await prisma.accessRule.findMany({
    where: {
      shopDomain: shop.domain,
      enabled: true,
      OR: [{ anyGroup: true }, { allowedTags: { has: group.customerTag } }],
    },
    orderBy: { createdAt: 'asc' },
  });
  return rules.flatMap((rule) =>
    ruleCollectionTitles(rule.collections).map((title): StorefrontPerk => ({
      kind: 'unlocked',
      text: `${title} unlocked`,
    })),
  );
}

function historyLine(entry: LedgerEntry, shop: Shop): StorefrontHistoryLine {
  const when = date(entry.createdAt, shop.timezone).replace(/, \d{4}$/, '');
  const amount = money(Math.abs(entry.amountCents), shop.currency);
  const added = entry.amountCents > 0;
  return {
    title: historyTitle(entry, shop),
    detail: [entry.note, when, entry.itemCount ? plural(entry.itemCount, 'item') : null].filter(Boolean).join(' · '),
    amount: `${added ? '+' : '−'}${amount}`,
    added,
  };
}

function historyTitle(entry: LedgerEntry, shop: Shop): string {
  switch (entry.kind) {
    case 'SPEND':
      return entry.orderName ? `Order ${entry.orderName}` : 'Order';
    case 'REFUND':
      return `${entry.orderName ? `Order ${entry.orderName}` : 'Order'} ${isCancellation(entry) ? 'cancelled' : 'refunded'}`;
    case 'TOP_UP':
      return shop.name ? `Top-up from ${shop.name}` : 'Top-up';
    case 'CREDIT_ISSUED':
      return 'Store credit added';
    case 'ADJUSTMENT':
      return entry.amountCents >= 0 ? 'Balance added' : 'Balance taken back';
  }
}

/**
 * What the bag will take from the allowance. Null when the bag is in another currency or there is no cap.
 * Above a store credit balance the shopper pays by card; above any other balance checkout stops the bag.
 */
export function bagCheck(
  balance: StorefrontBalance | null,
  bag: { totalCents: number; currency: string },
  shopCurrency: string,
): BagCheck | null {
  if (!balance || bag.currency !== shopCurrency) return null;
  const left = Math.max(0, balance.leftCents);
  const paid = Math.min(bag.totalCents, left);
  const above = bag.totalCents > left ? money(bag.totalCents - left, shopCurrency) : null;
  return {
    paid: money(paid, shopCurrency),
    paidPercent: left > 0 ? Math.round((paid / left) * 100) : 100,
    leftAfter: money(left - paid, shopCurrency),
    overBy: balance.storeCredit ? null : above,
    paidByCard: balance.storeCredit ? above : null,
  };
}

/**
 * Whether the product page should hide Add to cart. Uses the checkout engine, so the storefront and
 * checkout agree; only rules set to "Hide Add to cart" hide anything (checkout blocks the rest).
 */
export async function productAccess(
  shop: Shop,
  product: { id: string; title: string; collectionIds: string[] },
  customerId: string | null,
): Promise<ProductAccess> {
  // With checkout rules off nothing is enforced, so nothing is hidden either.
  if (currentMode(shop) === 'OFF') return { hide: false, message: null };
  const hideRules = await prisma.accessRule.findMany({
    where: { shopDomain: shop.domain, enabled: true, mode: 'HIDE' },
    select: { id: true },
  });
  if (hideRules.length === 0) return { hide: false, message: null };
  // The tags come from the app's own copy (kept by the customers/update webhook), never from the request:
  // the page could send any tags. Rules only allow group tags, and everyone with one has a row here.
  const employee = customerId
    ? await prisma.employee.findFirst({
        where: { shopDomain: shop.domain, customerId, status: 'ACTIVE' },
        select: { tags: true },
      })
    : null;
  const customer = customerId ? { id: customerId, tags: employee?.tags ?? [] } : null;
  const { config } = await currentFunctionConfig(shop);
  const hidden = new Set(hideRules.map((rule) => rule.id));
  const problem = findProblems(config, false, {
    localDate: '1970-01-01',
    currency: shop.currency,
    subtotal: '0',
    customer: customer ? { ...customer, allowance: null } : null,
    lines: [{ quantity: 1, product }],
  }).find((item) => (item.kind === 'notAllowed' || item.kind === 'signIn') && item.ruleId && hidden.has(item.ruleId));
  return problem ? { hide: true, message: problem.message } : { hide: false, message: null };
}
