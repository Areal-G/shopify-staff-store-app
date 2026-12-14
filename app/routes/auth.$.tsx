import type { HeadersFunction, LoaderFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { boundary } from '@shopify/shopify-app-react-router/server';
import { isPublicDemo } from '../services/demo.server';

export const loader = async ({ request }: LoaderFunctionArgs) => {
  // The public demo has no Shopify login.
  if (isPublicDemo()) throw new Response('Not found', { status: 404 });
  await authenticate.admin(request);

  return null;
};

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
