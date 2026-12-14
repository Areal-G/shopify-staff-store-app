import type { LoaderFunctionArgs } from 'react-router';
import { requireAdmin } from '../services/context.server';
import { exportAllData } from '../services/data-export.server';

// Settings > Your data > Export all data.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const zip = await exportAllData(shop);
  return new Response(zip, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="staff-store-data.zip"',
    },
  });
};
