import type { LoaderFunctionArgs } from 'react-router';
import { minorToDecimal } from '../../shared/money';
import { csvDownload, toCsv } from '../lib/export';
import { requireAdmin } from '../services/context.server';
import { employeeDirectory } from '../services/employee-directory.server';
import { DIRECTORY_SORTS, DIRECTORY_TABS } from '../lib/directory';
import { oneOf } from '../lib/params';

const STATUS = { low: 'Low', new: 'New', noaccount: 'No store account', removed: 'Removed', ok: 'Has access' } as const;

// The Employees list as a CSV, with the same tab, search, group and sort as the page.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const directory = await employeeDirectory(shop, {
    tab: oneOf(url.searchParams.get('tab'), DIRECTORY_TABS) ?? 'all',
    sort: oneOf(url.searchParams.get('sort'), DIRECTORY_SORTS) ?? 'least',
    groupId: url.searchParams.get('group') || null,
    search: url.searchParams.get('q'),
    all: true,
  });
  const money = (cents: number | null) => (cents === null ? '' : minorToDecimal(cents, shop.currency));
  const body = toCsv(
    ['name', 'email', 'group', `left_${shop.currency}`, `total_${shop.currency}`, 'last_order', 'status'],
    directory.rows.map((row) => [
      row.name,
      row.email ?? '',
      row.groupName ?? '',
      money(row.leftCents),
      money(row.totalCents),
      row.lastOrderAt ? row.lastOrderAt.toISOString().slice(0, 10) : '',
      STATUS[row.flag],
    ]),
  );
  return csvDownload(body, 'employees.csv');
};
