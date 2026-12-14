// The numbers on the overview: what needs attention, the four stat cards, spending by month, each group's
// use of its allowance and the next reset.

import type { Group, Shop } from '@prisma/client';
import prisma from '../db.server';
import { formatLocalDate, periodLabel, type Period } from '../../shared/periods';
import { balanceTotal, isLowBalance, netSpent } from '../lib/allowance';
import { daysUntil, localDateAt, periodWindowAt, type PeriodWindow } from '../lib/time-zones';
import { balancesFor, needsSettling } from './allowances.server';
import { GROUP_ORDER } from './membership.server';
import { ruleCollectionTitles } from '../lib/rule-collections';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface GroupUsage {
  id: string;
  name: string;
  tag: string;
  enabled: boolean;
  period: Period;
  allowanceCents: number | null;
  storeCredit: boolean;
  maxQuantityPerProduct: number | null;
  maxOrderValueCents: number | null;
  maxOrdersPerPeriod: number | null;
  priority: number;
  people: number;
  spentCents: number;
  totalCents: number | null;
  /** Orders by people in groups without an allowance (for the chart's footnote). */
  ordersCents: number;
  /** Collections only this group may buy. */
  lockedCollections: string[];
}

/** The period most allowance groups use: the overview talks about "this quarter" when that is it. */
export function mainPeriod(groups: readonly Pick<Group, 'period' | 'allowanceCents'>[]): Period {
  const counts = new Map<Period, number>();
  for (const group of groups) {
    if (group.allowanceCents === null) continue;
    counts.set(group.period, (counts.get(group.period) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'QUARTER';
}

export const PERIOD_THIS: Record<Period, string> = {
  MONTH: 'this month',
  QUARTER: 'this quarter',
  YEAR: 'this year',
  NEVER: 'so far',
};

export async function groupUsage(shop: Shop, now = new Date()): Promise<GroupUsage[]> {
  const [groups, employees, rules] = await Promise.all([
    prisma.group.findMany({ where: { shopDomain: shop.domain }, orderBy: GROUP_ORDER }),
    prisma.employee.findMany({
      where: { shopDomain: shop.domain, status: 'ACTIVE', groupId: { not: null } },
      include: { group: true },
    }),
    prisma.accessRule.findMany({ where: { shopDomain: shop.domain, enabled: true, anyGroup: false } }),
  ]);
  const balances = await balancesFor(shop, employees, now);
  return groups.map((group) => {
    const members = employees.filter((employee) => employee.groupId === group.id);
    let spentCents = 0;
    let totalCents = 0;
    for (const member of members) {
      const balance = balances.get(member.id);
      if (!balance) continue;
      spentCents += netSpent(balance.summary);
      totalCents += balanceTotal(balance.summary) ?? 0;
    }
    return {
      id: group.id,
      name: group.name,
      tag: group.customerTag,
      enabled: group.enabled,
      period: group.period,
      allowanceCents: group.allowanceCents,
      storeCredit: group.issueStoreCredit,
      maxQuantityPerProduct: group.maxQuantityPerProduct,
      maxOrderValueCents: group.maxOrderValueCents,
      maxOrdersPerPeriod: group.maxOrdersPerPeriod,
      priority: group.priority,
      people: members.length,
      spentCents: group.allowanceCents === null ? 0 : spentCents,
      totalCents: group.allowanceCents === null ? null : totalCents,
      ordersCents: group.allowanceCents === null ? spentCents : 0,
      lockedCollections: rules
        .filter((rule) => rule.allowedTags.length === 1 && rule.allowedTags[0] === group.customerTag)
        .flatMap((rule) => ruleCollectionTitles(rule.collections)),
    };
  });
}

export interface MonthBar {
  label: string;
  /** Net spending per allowance group, in group order. */
  values: { groupId: string; cents: number }[];
}

/** Allowance spending per calendar month of the current period (the last three months for other periods). */
export async function spendingByMonth(
  shop: Shop,
  window: PeriodWindow,
  groups: readonly GroupUsage[],
  now = new Date(),
) {
  const tracked = groups.filter((group) => group.allowanceCents !== null);
  const today = localDateAt(now, shop.timezone);
  const months: { year: number; month: number }[] = [];
  if (window.period === 'QUARTER' || window.period === 'YEAR' || window.period === 'MONTH') {
    const [year, month] = window.startDate.split('-').map(Number) as [number, number];
    const count = window.period === 'QUARTER' ? 3 : window.period === 'YEAR' ? 12 : 1;
    for (let index = 0; index < count; index++) {
      const at = year * 12 + month - 1 + index;
      months.push({ year: Math.floor(at / 12), month: (at % 12) + 1 });
    }
  } else {
    for (let index = 2; index >= 0; index--) {
      const at = today.year * 12 + today.month - 1 - index;
      months.push({ year: Math.floor(at / 12), month: (at % 12) + 1 });
    }
  }
  const entries = await prisma.ledgerEntry.findMany({
    where: {
      shopDomain: shop.domain,
      kind: { in: ['SPEND', 'REFUND'] },
      employee: { status: 'ACTIVE', groupId: { in: tracked.map((group) => group.id) } },
    },
    select: { kind: true, amountCents: true, orderId: true, createdAt: true, employee: { select: { groupId: true } } },
  });
  // A cancelled order comes off the month it was placed in.
  const placed = new Map<string, Date>();
  for (const entry of entries) if (entry.kind === 'SPEND' && entry.orderId) placed.set(entry.orderId, entry.createdAt);
  const bars: MonthBar[] = months.map(({ month }) => ({
    label: MONTHS[month - 1] ?? '',
    values: tracked.map((group) => ({ groupId: group.id, cents: 0 })),
  }));
  for (const entry of entries) {
    const when =
      entry.kind === 'REFUND' && entry.orderId ? (placed.get(entry.orderId) ?? entry.createdAt) : entry.createdAt;
    const date = localDateAt(when, shop.timezone);
    const index = months.findIndex((item) => item.year === date.year && item.month === date.month);
    if (index < 0) continue;
    const value = bars[index]?.values.find((item) => item.groupId === entry.employee.groupId);
    if (value && !(entry.kind === 'REFUND' && !shop.countRefunds)) value.cents += -entry.amountCents;
  }
  return bars;
}

export interface Attention {
  lowBalance: number;
  noAccount: number;
  unconfirmedCredit: number;
  snapshotsFailed: boolean;
  rulesNotSynced: boolean;
}

export async function attentionItems(shop: Shop, now = new Date()): Promise<Attention> {
  const employees = await prisma.employee.findMany({
    where: { shopDomain: shop.domain, status: 'ACTIVE', groupId: { not: null } },
    include: { group: true },
  });
  const balances = await balancesFor(shop, employees, now);
  const lowBalance = employees.filter((employee) => {
    const balance = balances.get(employee.id);
    return balance && employee.group && !employee.group.issueStoreCredit && isLowBalance(balance.summary);
  }).length;
  const pending = await prisma.ledgerEntry.findMany({
    where: { shopDomain: shop.domain, storeCreditStatus: { in: ['UNKNOWN', 'PENDING'] } },
    select: { storeCreditStatus: true, createdAt: true },
  });
  return {
    lowBalance,
    noAccount: employees.filter((employee) => employee.customerId === null).length,
    unconfirmedCredit: pending.filter((entry) => needsSettling(entry, now)).length,
    snapshotsFailed: shop.snapshotsFailedAt !== null,
    rulesNotSynced: shop.validationEnabled && shop.configSyncedAt === null,
  };
}

export interface PeriodInfo {
  period: Period;
  label: string;
  startDate: string;
  endDate: string;
  resetsInDays: number | null;
  window: PeriodWindow;
}

export function periodInfo(shop: Shop, period: Period, now = new Date()): PeriodInfo {
  const window = periodWindowAt(now, shop.timezone, period, shop.quarterStartMonth);
  const last = new Date(window.end.getTime() - 1);
  return {
    period,
    label: periodLabel(window.key, period),
    startDate: window.startDate,
    endDate: formatLocalDate(localDateAt(last, shop.timezone)),
    resetsInDays: period === 'NEVER' ? null : daysUntil(window.end, shop.timezone, now),
    window,
  };
}
