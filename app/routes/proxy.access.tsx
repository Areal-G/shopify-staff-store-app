import type { LoaderFunctionArgs } from 'react-router';
import type { ProductAccess } from '../../shared/storefront';
import { productQuery } from '../lib/storefront-params';
import { proxyJson, requireProxy } from '../services/proxy.server';
import { productAccess } from '../services/storefront.server';

const NOTHING_HIDDEN: ProductAccess = { hide: false, message: null };

// The product page embed: whether to hide Add to cart for this shopper, and the message to show instead.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const context = await requireProxy(request);
  if (!context) return proxyJson(NOTHING_HIDDEN);
  const product = productQuery(context.params);
  if (!product) return proxyJson({ error: 'Send the product id as ?product=123' }, 400);
  return proxyJson(await productAccess(context.shop, product, context.customerId));
};
