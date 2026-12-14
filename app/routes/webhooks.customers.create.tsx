import type { ActionFunctionArgs } from 'react-router';
import { adminForWebhook } from '../services/context.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';
import { handleCustomerUpdated, type CustomerPayload } from '../services/webhooks.server';

// customers/create: HMAC, topic and size checked by receiveWebhook; applied once per delivery.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'customers/create');
  return respond(
    delivery,
    await handleCustomerUpdated(delivery, context.payload as CustomerPayload, adminForWebhook(context.admin)),
  );
};
