import type { LoaderFunctionArgs } from 'react-router';
import { CSV_COLUMNS } from '../lib/employee-csv';
import { csvDownload, toCsv } from '../lib/export';
import { requireAdmin } from '../services/context.server';
import { listGroups } from '../services/groups.server';

// A CSV with the right columns and one example row per group.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const groups = await listGroups(shop.domain);
  const names = groups.length ? groups.map((group) => group.name) : ['Staff'];
  const rows = names.map((name, index) => [`person${String(index + 1)}@example.com`, 'First', 'Last', name, '']);
  return csvDownload(toCsv(CSV_COLUMNS, rows), 'employees-template.csv');
};
