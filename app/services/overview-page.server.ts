// Everything the overview page shows, in one call: the setup guide for a new store, otherwise the
// attention box, the stat cards, the spending chart, the groups and the latest activity.

import type { Shop } from '@prisma/client';
import prisma from '../db.server';
import { eventKind } from '../lib/audit-events';
import { actorLabel, dayAndTime, localDay, timeAgo } from '../lib/format';
import { attentionItems, groupUsage, mainPeriod, periodInfo, PERIOD_THIS, spendingByMonth } from './overview.server';
import { currentMode, showSetupGuide } from './settings.server';

/** How many shades the chart has (app.css .shade-0 to .shade-4); the biggest spender gets the darkest. */
export const CHART_SHADES = 5;
/** Events this recent show as "2 hours ago"; older ones as a day and time. */
const RECENT_MS = 4 * 3_600_000;
const RECENT_EVENTS = 4;

export async function overviewPage(shop: Shop, demo: boolean, now = new Date()) {
  const guide = await showSetupGuide(shop);
  if (guide.show) return { kind: 'guide' as const, demo, steps: guide.steps };

  const groups = await groupUsage(shop, now);
  const period = mainPeriod(groups);
  const info = periodInfo(shop, period, now);
  const [attention, months, recent, credit, unconfirmed] = await Promise.all([
    attentionItems(shop, now),
    spendingByMonth(shop, info.window, groups, now),
    prisma.auditEvent.findMany({
      where: { shopDomain: shop.domain },
      orderBy: { createdAt: 'desc' },
      take: RECENT_EVENTS,
    }),
    prisma.ledgerEntry.findMany({
      where: {
        shopDomain: shop.domain,
        kind: 'CREDIT_ISSUED',
        periodKey: info.window.key,
        storeCreditStatus: 'ISSUED',
      },
      select: { amountCents: true, employeeId: true, employee: { select: { group: { select: { name: true } } } } },
    }),
    prisma.ledgerEntry.findFirst({
      where: { shopDomain: shop.domain, storeCreditStatus: { in: ['UNKNOWN', 'PENDING'] } },
      select: { employeeId: true },
    }),
  ]);

  const tracked = groups.filter((group) => group.allowanceCents !== null && group.totalCents !== null);
  // "Spent this quarter" adds up only the groups whose periods are quarters: a monthly group's month or a
  // yearly group's year is a different span of time. Those groups are named under the card instead.
  const inPeriod = tracked.filter((group) => group.period === period);
  const creditGroups = [...new Set(credit.map((entry) => entry.employee.group?.name).filter(Boolean))];
  // The chart stacks the biggest spender at the bottom in the darkest shade.
  const series = [...tracked]
    .sort((a, b) => b.spentCents - a.spentCents)
    .map((group, index) => ({ id: group.id, name: group.name, cents: group.spentCents, shade: index % CHART_SHADES }));

  return {
    kind: 'overview' as const,
    demo,
    currency: shop.currency,
    mode: currentMode(shop),
    period: {
      label: info.label,
      start: localDay(info.startDate),
      end: localDay(info.endDate),
      resetsInDays: info.resetsInDays,
      resetDay: info.resetsInDays === null ? null : localDay(nextDay(info.endDate), true),
      this: PERIOD_THIS[period],
      never: period === 'NEVER',
    },
    attention: { ...attention, unconfirmedEmployeeId: unconfirmed?.employeeId ?? null },
    stats: {
      people: groups.reduce((sum, group) => sum + group.people, 0),
      groups: groups.length,
      withAllowance: tracked.reduce((sum, group) => sum + group.people, 0),
      spentCents: inPeriod.reduce((sum, group) => sum + group.spentCents, 0),
      totalCents: inPeriod.reduce((sum, group) => sum + (group.totalCents ?? 0), 0),
      otherPeriodGroups: tracked.filter((group) => group.period !== period).map((group) => group.name),
      creditCents: credit.reduce((sum, entry) => sum + entry.amountCents, 0),
      creditPeople: new Set(credit.map((entry) => entry.employeeId)).size,
      creditGroup: creditGroups.length === 1 ? (creditGroups[0] ?? null) : null,
      creditGroupsExist: groups.some((group) => group.storeCredit && group.allowanceCents !== null),
    },
    months: months.map((month) => ({
      label: month.label,
      parts: series.map((item) => ({
        shade: item.shade,
        cents: month.values.find((value) => value.groupId === item.id)?.cents ?? 0,
      })),
    })),
    series,
    untracked: groups
      .filter((group) => group.allowanceCents === null && group.ordersCents > 0)
      .map((group) => ({ name: group.name, cents: group.ordersCents })),
    groups: groups.map((group) => ({
      id: group.id,
      name: group.name,
      tag: group.tag,
      enabled: group.enabled,
      people: group.people,
      allowanceCents: group.allowanceCents,
      periodName: group.period,
      storeCredit: group.storeCredit,
      maxOrderValueCents: group.maxOrderValueCents,
      spentCents: group.spentCents,
      totalCents: group.totalCents,
      locked: group.lockedCollections,
    })),
    resetGroups: tracked.filter((group) => group.period !== 'NEVER').map((group) => group.name),
    recent: recent.map((event) => ({
      id: event.id,
      kind: eventKind(event.action),
      summary: event.summary,
      who: actorLabel(event.actor),
      when:
        now.getTime() - event.createdAt.getTime() < RECENT_MS
          ? timeAgo(event.createdAt, now)
          : dayAndTime(event.createdAt, shop.timezone, now),
    })),
  };
}

export type OverviewPage = Awaited<ReturnType<typeof overviewPage>>;
export type OverviewData = Extract<OverviewPage, { kind: 'overview' }>;

/** "2026-12-31" -> "2027-01-01": the day a period that ends on the given day starts again. */
function nextDay(value: string): string {
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}
