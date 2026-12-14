import type { LoaderFunctionArgs } from 'react-router';
import { minorToDecimal } from '../../shared/money';
import { toCsv } from '../lib/export';
import { requireAdmin } from '../services/context.server';
import { employeeDirectory } from '../services/employee-directory.server';
import { DIRECTORY_SORTS, DIRECTORY_TABS, type DirectorySort, type DirectoryTab } from '../lib/directory';

const STATUS = { low: 'Low', new: 'New', noaccount: 'No store account', removed: 'Removed', ok: 'Has access' } as const;

// The Employees list as a CSV, with the same tab, search, group and sort as the page.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const url = new URL(request.url);
  const tab = url.searchParams.get('tab');
  const sort = url.searchParams.get('sort');
  const directory = await employeeDirectory(shop, {
    tab: (DIRECTORY_TABS as readonly string[]).includes(tab ?? '') ? (tab as DirectoryTab) : 'all',
    sort: (DIRECTORY_SORTS as readonly string[]).includes(sort ?? '') ? (sort as DirectorySort) : 'least',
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
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="employees.csv"',
    },
  });
};
