import type { ActionFunctionArgs } from 'react-router';
import { adminForWebhook } from '../services/context.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';
import { handleCheckoutUpdated, type CheckoutPayload } from '../services/webhooks.server';

// checkouts/update: what checkout stopped, logged once per checkout and rule.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'checkouts/update');
  return respond(
    delivery,
    await handleCheckoutUpdated(delivery, context.payload as CheckoutPayload, adminForWebhook(context.admin)),
  );
};
