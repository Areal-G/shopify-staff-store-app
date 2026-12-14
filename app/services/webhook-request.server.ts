// Receiving a webhook: size limit, HMAC (authenticate.webhook), and the checks the HMAC does not cover.
// Shopify signs the body only, so the topic and shop headers are checked against what this route handles
// and, for the privacy topics, against the shop named inside the signed body.

import { authenticate } from '../shopify.server';
import type { Delivery } from './webhooks.server';

/** Shopify's largest payloads (orders with many lines) stay well under this. */
export const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;

/** Request headers say "orders/create"; the library reports "ORDERS_CREATE". */
function storedTopic(topic: string): string {
  return topic.toUpperCase().replace(/[/.]/g, '_');
}

export async function receiveWebhook(request: Request, topic: string, options: { compliance?: boolean } = {}) {
  const length = Number(request.headers.get('Content-Length') ?? 0);
  if (length > MAX_WEBHOOK_BYTES) throw new Response(null, { status: 413 });

  const context = await authenticate.webhook(request);
  if (context.topic !== storedTopic(topic)) throw new Response(null, { status: 400 });
  if (options.compliance) {
    const shopInBody = (context.payload as { shop_domain?: unknown } | null)?.shop_domain;
    if (shopInBody !== context.shop) throw new Response(null, { status: 400 });
  }
  // The topic is part of the id: retries of one delivery share it, and two topics never collide.
  const delivery: Delivery = {
    id: `${topic}:${context.eventId ?? context.webhookId}`,
    shop: context.shop,
    topic,
  };
  return { context, delivery };
}
