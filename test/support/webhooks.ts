// Builds webhook requests the way Shopify sends them: JSON body, X-Shopify-* headers and an HMAC-SHA256
// of the raw body, base64 encoded, keyed with the app's secret.
import { createHmac, randomUUID } from 'node:crypto';
import type { ActionFunctionArgs } from 'react-router';

export const WEBHOOK_SECRET = 'test-webhook-secret';

export interface SignedWebhook {
  topic: string;
  shop: string;
  payload: unknown;
  webhookId?: string;
  eventId?: string;
  secret?: string;
  /** Overrides the computed HMAC. */
  hmac?: string;
}

export function signedWebhookRequest(webhook: SignedWebhook): Request {
  const body = JSON.stringify(webhook.payload);
  const hmac =
    webhook.hmac ??
    createHmac('sha256', webhook.secret ?? WEBHOOK_SECRET)
      .update(body, 'utf8')
      .digest('base64');
  const headers = new Headers({
    'Content-Type': 'application/json',
    'X-Shopify-Hmac-Sha256': hmac,
    'X-Shopify-Topic': webhook.topic,
    'X-Shopify-Shop-Domain': webhook.shop,
    'X-Shopify-API-Version': '2026-10',
    'X-Shopify-Webhook-Id': webhook.webhookId ?? randomUUID(),
    'X-Shopify-Triggered-At': new Date().toISOString(),
    'Content-Length': String(Buffer.byteLength(body)),
  });
  if (webhook.eventId) headers.set('X-Shopify-Event-Id', webhook.eventId);
  return new Request(`http://localhost:3000/webhooks/${webhook.topic}`, { method: 'POST', headers, body });
}

type Action = (args: ActionFunctionArgs) => Promise<Response>;

/** Calls a route action and returns its status, including the Responses that authenticate.webhook throws. */
export async function deliver(action: Action, webhook: SignedWebhook): Promise<number> {
  const request = signedWebhookRequest(webhook);
  try {
    const response = await action({ request, params: {}, context: {} } as ActionFunctionArgs);
    return response.status;
  } catch (thrown) {
    if (thrown instanceof Response) return thrown.status;
    throw thrown;
  }
}
