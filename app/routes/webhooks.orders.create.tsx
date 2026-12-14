import type { ActionFunctionArgs } from 'react-router';
import { adminForWebhook } from '../services/context.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';
import { handleOrderCreated, type OrderPayload } from '../services/webhooks.server';

// orders/create: HMAC, topic and size checked by receiveWebhook; applied once per delivery.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'orders/create');
  return respond(
    delivery,
    await handleOrderCreated(delivery, context.payload as OrderPayload, adminForWebhook(context.admin)),
  );
};
