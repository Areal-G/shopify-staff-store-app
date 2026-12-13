import type { ActionFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { adminForWebhook } from '../services/context.server';
import { handleOrderCancelled, type OrderPayload } from '../services/webhooks.server';
import { respond } from '../services/webhook-response.server';

// orders/cancelled: verified by authenticate.webhook (HMAC; 401 when it does not match), applied once per event.
export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.webhook(request);
  const delivery = { id: context.eventId ?? context.webhookId, shop: context.shop, topic: 'orders/cancelled' };
  return respond(
    delivery,
    await handleOrderCancelled(delivery, context.payload as OrderPayload, adminForWebhook(context.admin)),
  );
};
