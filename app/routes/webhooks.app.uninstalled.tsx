import type { ActionFunctionArgs } from 'react-router';
import { authenticate } from '../shopify.server';
import { respond } from '../services/webhook-response.server';
import { handleAppUninstalled } from '../services/webhooks.server';

// app/uninstalled can arrive more than once and after the sessions are gone; the handler copes with both.
export const action = async ({ request }: ActionFunctionArgs) => {
  const context = await authenticate.webhook(request);
  const delivery = { id: context.eventId ?? context.webhookId, shop: context.shop, topic: 'app/uninstalled' };
  return respond(delivery, await handleAppUninstalled(delivery));
};
