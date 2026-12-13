import type { LoaderFunctionArgs } from 'react-router';
import { requireAdmin } from '../services/context.server';
import { listGroups } from '../services/groups.server';

// A CSV with the right columns and one example row per group.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const groups = await listGroups(shop.domain);
  const examples = (groups.length ? groups : [{ name: 'Staff' }]).map(
    (group, index) => `person${String(index + 1)}@example.com,First,Last,${group.name},`,
  );
  const body = ['email,first_name,last_name,group,customer_id', ...examples].join('\r\n') + '\r\n';
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="employees-template.csv"',
    },
  });
};
