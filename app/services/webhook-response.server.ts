import type { Delivery, WebhookOutcome } from './webhooks.server';

/** Shopify only needs a 2xx; the outcome goes to the log (one line per delivery, no payload). */
export function respond(delivery: Delivery, outcome: WebhookOutcome): Response {
  console.info(
    JSON.stringify({ msg: 'webhook', topic: delivery.topic, shop: delivery.shop, id: delivery.id, outcome }),
  );
  return new Response(null, { status: 200 });
}
