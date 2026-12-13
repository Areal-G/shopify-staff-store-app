import type { ActionFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { handleShopRedact } from '../services/privacy.server';
import { respond } from '../services/webhook-response.server';

// shop/redact: sent 48 hours after uninstall; deletes everything stored for the shop.
export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.webhook(request);
  const delivery = { id: context.eventId ?? context.webhookId, shop: context.shop, topic: 'shop/redact' };
  return respond(delivery, await handleShopRedact(delivery));
};
