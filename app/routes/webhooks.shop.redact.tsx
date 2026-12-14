import type { ActionFunctionArgs } from 'react-router';
import { handleShopRedact } from '../services/privacy.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';

// shop/redact: sent 48 hours after uninstall; deletes everything stored for the shop (never an installed one).
export const action = async ({ request }: ActionFunctionArgs) => {
  const { delivery } = await receiveWebhook(request, 'shop/redact', { compliance: true });
  return respond(delivery, await handleShopRedact(delivery));
};
