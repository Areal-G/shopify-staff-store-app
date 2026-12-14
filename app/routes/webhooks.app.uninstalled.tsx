import type { ActionFunctionArgs } from 'react-router';
import { receiveWebhook } from '../services/webhook-request.server';
import { respond } from '../services/webhook-response.server';
import { handleAppUninstalled } from '../services/webhooks.server';

// app/uninstalled can arrive more than once and after the sessions are gone; the handler copes with both.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { delivery } = await receiveWebhook(request, 'app/uninstalled');
  return respond(delivery, await handleAppUninstalled(delivery));
};
