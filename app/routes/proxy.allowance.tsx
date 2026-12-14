import type { LoaderFunctionArgs } from 'react-router';
import type { AllowanceAnswer } from '../../shared/storefront';
import { bagQuery } from '../lib/storefront-params';
import { proxyJson, requireProxy } from '../services/proxy.server';
import { bagCheck, storefrontAllowance } from '../services/storefront.server';

const answer = (body: AllowanceAnswer) => body;

// The account block and the bag block: the signed-in shopper's allowance, and what their bag takes from it.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const context = await requireProxy(request);
  if (!context?.customerId) return proxyJson(answer({ show: false }));
  const allowance = await storefrontAllowance(context.shop, context.customerId);
  const bag = bagQuery(context.params);
  if (!allowance.show || !bag) return proxyJson(answer(allowance));
  return proxyJson(answer({ ...allowance, bag: bagCheck(allowance.balance, bag, context.shop.currency) }));
};
