import type { ActionFunctionArgs } from 'react-router';
import { handleCustomerDataRequest, type CustomerPrivacyPayload } from '../services/privacy.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';

// customers/data_request (privacy): HMAC, topic, size and the shop named in the body checked by receiveWebhook.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'customers/data_request', { compliance: true });
  return respond(delivery, await handleCustomerDataRequest(delivery, context.payload as CustomerPrivacyPayload));
};
