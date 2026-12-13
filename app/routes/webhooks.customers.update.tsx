import type { ActionFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { adminForWebhook } from '../services/context.server';
import { handleCustomerUpdated, type CustomerPayload } from '../services/webhooks.server';
import { respond } from '../services/webhook-response.server';

// customers/update: verified by authenticate.webhook (HMAC; 401 when it does not match), applied once per event.
export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.webhook(request);
  const delivery = { id: context.eventId ?? context.webhookId, shop: context.shop, topic: 'customers/update' };
  return respond(
    delivery,
    await handleCustomerUpdated(delivery, context.payload as CustomerPayload, adminForWebhook(context.admin)),
  );
};
