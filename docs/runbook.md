# Runbook

## Start, stop, reset

```sh
docker compose up -d --wait        # Postgres on 127.0.0.1:5442
npm run dev:demo                   # demo mode on http://localhost:3000, no Shopify account
npm run dev                        # the real app through the Shopify CLI (after `npm run config:link`)
docker compose down                # stop Postgres, keep the data
docker compose down -v             # stop and delete the local database
```

`npm run dev:demo` and `npm run dev` both run `prisma migrate deploy` first. On Windows, stopping `npm run dev:demo`
from a task manager can leave the `react-router dev` process holding port 3000; stop that `node.exe` too.

The demo data is seeded on the first request after the server starts. Settings → _Reset the demo data_ or _Start
with an empty shop_ starts again without a restart.

## Checkout rules did not reach Shopify

The overview shows "The latest rules did not reach Shopify" when a push failed (`[sync] could not push the checkout
rules` in the log). Checkout keeps using the previous rules until a push succeeds.

1. Settings → _Sync now_. It sends the rules and every employee's allowance balance.
2. If it fails again with "Extension not found", the Function is not deployed for this app: run `npm run deploy`, or
   keep `npm run dev` running (it serves the Function to development stores).
3. If Shopify refuses the validation on a live store, the store is not on Shopify Plus; custom apps cannot run
   Functions there.

## Store credit that needs a look

An entry marked _Check in Shopify_ on an employee's page means the app asked Shopify for store credit and got no
answer (a timeout or a 5xx). Shopify may or may not have issued it, and the app does not retry on its own because
Shopify has no way to deduplicate store credit.

1. Open the customer in the Shopify admin and look at their store credit history.
2. On the employee's page, press _It is in Shopify_ or _It is not_.
3. If it is not, issue it again (the group page's _Issue this period's store credit_, or a top-up).

Entries that stay `PENDING` mean the app stopped between recording the intent and asking Shopify; treat them the same
way.

## An employee was charged against the wrong period or amount

Corrections never edit the ledger. On the employee's page, _Top up or adjust_ → _Correct: add_ or _Correct: take away_
with a note. It lands in the current period and the audit log.

## Webhooks

- Every delivery is logged as one JSON line: `{"msg":"webhook","topic":"orders/create","shop":"…","id":"…","outcome":"processed"}`.
  `outcome` is `processed`, `ignored` (not an employee, unknown order, older update) or `duplicate`.
- A 401 means the HMAC did not match: `SHOPIFY_API_SECRET` is not the app's secret. Webhooks sent by hand from the
  store's notification settings are signed differently and always fail this check; use `shopify app webhook trigger`.
- Shopify retries failed deliveries for 48 hours and removes the subscription after repeated failures. Applying them
  again is safe.
- To see what was applied: `SELECT topic, count(*) FROM "WebhookDelivery" WHERE "shopDomain" = '…' GROUP BY topic;`

## Rate limits

The Admin API gives each store a cost bucket. The client waits when it is empty (log line
`[admin-api] <Operation> throttled; retry 1 in 1200 ms`). A large CSV import makes two or three calls per row
(find the customer, tag them; balances go in batches of 25); 5,000 rows take a few minutes on a standard store and the import page waits for them. Split
very large files.

## Common log lines

| Line                                                      | Meaning                                                                            |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `[admin-api] … http-429; retry …`                         | Shopify asked to slow down; handled                                                |
| `[admin-api] … http-503; retry …` or `… network; retry …` | A 5xx or a dropped connection on a read; handled                                   |
| `[allowance] could not update the checkout snapshot`      | An employee's balance did not reach Shopify; the next order or _Sync now_ fixes it |
| `[sync] could not push the checkout rules`                | See above                                                                          |
| `[import] row failed`                                     | An unexpected error on one CSV row; the import page lists the row                  |

## Privacy requests

- `customers/data_request`: Settings → _Privacy requests_ lists them with a JSON download. Send it to the customer
  within 30 days; the app does not contact anyone.
- `customers/redact` and `shop/redact` are applied at once and recorded in the audit log (without personal details).

## Secrets

`SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` come from the app in the Partner Dashboard (the CLI sets them during
`shopify app dev`). Only `.env.example` is in git; `.env` is ignored. The docker-compose database password is for local
use only. Demo mode never needs either key and cannot start on a non-local URL.

## Upgrading the API version

1. Change `ApiVersion` in `app/shopify.server.ts` and `api_version` in `shopify.app.toml`.
2. `npx graphql-codegen --project default` downloads the new schema and checks every operation; fix what breaks.
3. For the Function, `shopify app function schema` (needs a login) updates `schema.graphql`; then change
   `api_version` in `extensions/staff-store-validation/shopify.extension.toml` and run `npm run test:function`.
