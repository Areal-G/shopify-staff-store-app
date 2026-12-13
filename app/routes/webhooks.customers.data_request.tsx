import type { ActionFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { handleCustomerDataRequest, type CustomerPrivacyPayload } from '../services/privacy.server';
import { respond } from '../services/webhook-response.server';

// customers/data_request: verified by authenticate.webhook (HMAC; 401 when it does not match), applied once per event.
export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.webhook(request);
  const delivery = { id: context.eventId ?? context.webhookId, shop: context.shop, topic: 'customers/data_request' };
  return respond(delivery, await handleCustomerDataRequest(delivery, context.payload as CustomerPrivacyPayload));
};
