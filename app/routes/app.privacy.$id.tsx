import type { LoaderFunctionArgs } from 'react-router';
import prisma from '../db.server';
import { requireAdmin } from '../services/context.server';

// The copy kept for a customers/data_request, for the store owner to pass on.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { shop } = await requireAdmin(request);
  const item = await prisma.dataRequest.findFirst({ where: { id: params.id ?? '', shopDomain: shop.domain } });
  if (!item) throw new Response('Not found', { status: 404 });
  return new Response(JSON.stringify(item.payload, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="data-request-${item.requestId.replace(/[^\w-]/g, '_')}.json"`,
      'Cache-Control': 'no-store',
    },
  });
};
