// "Export all data": everything the app holds for a store, as CSV files in one ZIP.

import type { Shop } from '@prisma/client';
import { minorToDecimal } from '../../shared/money';
import prisma from '../db.server';
import { toCsv, zipFiles } from '../lib/export';
import { actorLabel, personName } from '../lib/format';
import { ruleCollectionTitles } from '../lib/rule-collections';

const MAX_ROWS = 50_000;

export async function exportAllData(shop: Shop, now = new Date()): Promise<Uint8Array<ArrayBuffer>> {
  const where = { shopDomain: shop.domain };
  const [groups, rules, employees, ledger, events] = await Promise.all([
    prisma.group.findMany({ where, orderBy: { priority: 'asc' } }),
    prisma.accessRule.findMany({ where, orderBy: { createdAt: 'asc' } }),
    prisma.employee.findMany({ where, include: { group: true }, orderBy: { createdAt: 'desc' }, take: MAX_ROWS + 1 }),
    prisma.ledgerEntry.findMany({
      where,
      include: { employee: true },
      orderBy: { createdAt: 'desc' },
      take: MAX_ROWS + 1,
    }),
    prisma.auditEvent.findMany({ where, orderBy: { createdAt: 'desc' }, take: MAX_ROWS + 1 }),
  ]);
  // Past MAX_ROWS a file keeps the newest rows, and README.txt says which files were cut short.
  const cut = [
    employees.length > MAX_ROWS ? 'employees.csv' : null,
    ledger.length > MAX_ROWS ? 'allowance-ledger.csv' : null,
    events.length > MAX_ROWS ? 'audit-log.csv' : null,
  ].filter((name): name is string => name !== null);
  const newest = <T>(rows: T[]): T[] => rows.slice(0, MAX_ROWS).reverse();
  const amount = (cents: number | null) => (cents === null ? '' : minorToDecimal(cents, shop.currency));

  return zipFiles(
    [
      {
        name: 'groups.csv',
        content: toCsv(
          [
            'name',
            'tag',
            'priority',
            'period',
            `allowance_${shop.currency}`,
            'store_credit',
            'max_per_product',
            `max_order_${shop.currency}`,
            'max_orders_per_period',
            'on',
          ],
          groups.map((group) => [
            group.name,
            group.customerTag,
            group.priority,
            group.period,
            amount(group.allowanceCents),
            group.issueStoreCredit,
            group.maxQuantityPerProduct,
            amount(group.maxOrderValueCents),
            group.maxOrdersPerPeriod,
            group.enabled,
          ]),
        ),
      },
      {
        name: 'access-rules.csv',
        content: toCsv(
          ['collections', 'allowed_tags', 'any_group', 'max_per_order', 'mode', 'message', 'on'],
          rules.map((rule) => [
            ruleCollectionTitles(rule.collections).join('; '),
            rule.allowedTags.join('; '),
            rule.anyGroup,
            rule.maxPerOrder,
            rule.mode,
            rule.message,
            rule.enabled,
          ]),
        ),
      },
      {
        name: 'employees.csv',
        content: toCsv(
          ['name', 'email', 'group', 'status', 'customer_id', 'tags', 'added'],
          newest(employees).map((employee) => [
            personName(employee),
            employee.email,
            employee.group?.name,
            employee.status,
            employee.customerId,
            employee.tags.join('; '),
            employee.createdAt,
          ]),
        ),
      },
      {
        name: 'allowance-ledger.csv',
        content: toCsv(
          ['time_utc', 'employee', 'period', 'kind', `amount_${shop.currency}`, 'order', 'note', 'by'],
          newest(ledger).map((entry) => [
            entry.createdAt,
            personName(entry.employee),
            entry.periodKey,
            entry.kind,
            amount(entry.amountCents),
            entry.orderName,
            entry.note,
            actorLabel(entry.actor),
          ]),
        ),
      },
      {
        name: 'audit-log.csv',
        content: toCsv(
          ['time_utc', 'who', 'action', 'what_happened'],
          newest(events).map((event) => [event.createdAt, actorLabel(event.actor), event.action, event.summary]),
        ),
      },
      ...(cut.length
        ? [
            {
              name: 'README.txt',
              content: `${cut.join(', ')} hold${cut.length === 1 ? 's' : ''} only the newest ${MAX_ROWS.toLocaleString('en-US')} rows. Older rows are still in the app.\n`,
            },
          ]
        : []),
    ],
    now,
  );
}
