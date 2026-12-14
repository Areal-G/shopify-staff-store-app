import type { ActionFunctionArgs } from 'react-router';
import { adminForWebhook } from '../services/context.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';
import { handleRefundCreated, type RefundPayload } from '../services/webhooks.server';

// refunds/create: part of an order refunded; the money goes back to the allowance when refunds count.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'refunds/create');
  return respond(
    delivery,
    await handleRefundCreated(delivery, context.payload as RefundPayload, adminForWebhook(context.admin)),
  );
};
