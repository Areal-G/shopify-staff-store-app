import type { ActionFunctionArgs } from 'react-router';
import { adminForWebhook } from '../services/context.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';
import { handleShopUpdated, type ShopPayload } from '../services/webhooks.server';

// shop/update: HMAC, topic and size checked by receiveWebhook; applied once per delivery.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'shop/update');
  return respond(
    delivery,
    await handleShopUpdated(delivery, context.payload as ShopPayload, adminForWebhook(context.admin)),
  );
};
