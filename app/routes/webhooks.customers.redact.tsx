import type { ActionFunctionArgs } from 'react-router';
import { handleCustomerRedact, type CustomerPrivacyPayload } from '../services/privacy.server';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';

// customers/redact (privacy): HMAC, topic, size and the shop named in the body checked by receiveWebhook.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { context, delivery } = await receiveWebhook(request, 'customers/redact', { compliance: true });
  return respond(delivery, await handleCustomerRedact(delivery, context.payload as CustomerPrivacyPayload));
};
