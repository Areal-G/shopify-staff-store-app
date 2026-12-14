// The numbers on the overview: what needs attention, the four stat cards, spending by month, each group's
// use of its allowance and the next reset.

import { Prisma, type Shop } from '@prisma/client';
import prisma from '../db.server';
import { formatLocalDate, periodLabel, type Period } from '../../shared/periods';
import { balanceTotal, isLowBalance, netSpent } from '../lib/allowance';
import { daysUntil, localDateAt, periodWindowAt, startOfLocalDay, type PeriodWindow } from '../lib/time-zones';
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

/**
 * The period most people with an allowance are on: the overview talks about "this quarter" when that is it.
 * Counting people rather than groups keeps a small monthly group from setting the overview's period.
 */
export function mainPeriod(groups: readonly Pick<GroupUsage, 'period' | 'allowanceCents' | 'people'>[]): Period {
  const counts = new Map<Period, number>();
  for (const group of groups) {
    if (group.allowanceCents === null) continue;
    counts.set(group.period, (counts.get(group.period) ?? 0) + Math.max(group.people, 1));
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

interface Month {
  year: number;
  month: number;
}

function nextMonth({ year, month }: Month): Month {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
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
  const months: Month[] = [];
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
  const bars: MonthBar[] = months.map(({ month }) => ({
    label: MONTHS[month - 1] ?? '',
    values: tracked.map((group) => ({ groupId: group.id, cents: 0 })),
  }));
  if (tracked.length === 0) return bars;

  // Month n is [edges[n], edges[n + 1]); createdAt is stored as UTC without a zone, so the edges are too.
  const edges = [...months, nextMonth(months[months.length - 1] ?? today)].map((item) =>
    startOfLocalDay({ year: item.year, month: item.month, day: 1 }, shop.timezone).toISOString(),
  );
  const buckets = Prisma.sql`ARRAY[${Prisma.join(edges)}]::timestamp[]`;
  const groupIds = Prisma.join(tracked.map((group) => group.id));
  // Summed by the database, so the cost does not grow with the store's whole order history. A refund or
  // cancellation comes off the month its order was placed in (and only when the store counts refunds).
  const rows = await prisma.$queryRaw<{ groupId: string; bucket: number; cents: bigint }[]>`
    SELECT e."groupId", width_bucket(s."createdAt", ${buckets}) AS bucket,
           SUM(-s."amountCents" - COALESCE(back.cents, 0) * ${shop.countRefunds ? 1 : 0})::bigint AS cents
    FROM "LedgerEntry" s
    JOIN "Employee" e ON e.id = s."employeeId"
    LEFT JOIN LATERAL (
      SELECT SUM(r."amountCents") AS cents FROM "LedgerEntry" r
      WHERE r."shopDomain" = s."shopDomain" AND r."orderId" = s."orderId" AND r.kind = 'REFUND'
    ) back ON true
    WHERE s."shopDomain" = ${shop.domain} AND s.kind = 'SPEND' AND e.status = 'ACTIVE'
      AND e."groupId" IN (${groupIds})
      AND s."createdAt" >= ${edges[0]}::timestamp AND s."createdAt" < ${edges[edges.length - 1]}::timestamp
    GROUP BY 1, 2`;
  for (const row of rows) {
    const value = bars[row.bucket - 1]?.values.find((item) => item.groupId === row.groupId);
    if (value) value.cents += Number(row.cents);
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
