import type { LoaderFunctionArgs } from 'react-router';
import { requireAdmin } from '../services/context.server';
import { listGroups } from '../services/groups.server';

/**
 * One CSV field: quoted when it holds a comma, quote or line break, and with a leading ' when it starts like
 * a spreadsheet formula (=, +, -, @), so a group name cannot run as one when the file is opened.
 */
function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

// A CSV with the right columns and one example row per group.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const groups = await listGroups(shop.domain);
  const examples = (groups.length ? groups : [{ name: 'Staff' }]).map(
    (group, index) => `person${String(index + 1)}@example.com,First,Last,${csvField(group.name)},`,
  );
  const body = ['email,first_name,last_name,group,customer_id', ...examples].join('\r\n') + '\r\n';
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="employees-template.csv"',
    },
  });
};
