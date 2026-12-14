# Architecture

## Pieces

| Piece               | Where                                     | What it does                                                                                                                                 |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin pages         | `app/routes/app.*.tsx`                    | Polaris web components inside the Shopify admin (App Bridge), or inside the demo frame                                                       |
| Services            | `app/services/*.server.ts`                | Everything that changes data: groups and rules, employees and import, allowances and store credit, sync to Shopify, webhooks, privacy, audit |
| Admin client        | `app/services/admin-client.server.ts`     | Wraps `admin.graphql`: retries, throttling, typed results, user errors as exceptions                                                         |
| Admin operations    | `app/services/admin-operations.server.ts` | Every GraphQL document the app sends, checked against the 2026-10 schema by codegen (`app/types/`)                                           |
| Fake Admin API      | `app/services/fake-admin/`                | The same operations answered from memory, with a cost bucket; used by demo mode and the tests                                                |
| Webhook routes      | `app/routes/webhooks.*.tsx`               | `authenticate.webhook` (HMAC), then the handler in `webhooks.server.ts` or `privacy.server.ts`                                               |
| Validation Function | `extensions/staff-store-validation/`      | Runs at checkout as WebAssembly; `src/engine.ts` holds the rules                                                                             |
| Shared code         | `shared/`                                 | Money, periods and the config format, imported by both the app and the Function                                                              |
| Database            | `prisma/schema.prisma`                    | Postgres: sessions, shops, groups, rules, employees, ledger, audit log, webhook deliveries, data requests                                    |

## The data model

- **Shop**: one row per installed store, with its currency and IANA time zone (read from Shopify on install), the id of
  the checkout validation, whether it is on, and a config version.
- **Group**: a customer tag (`staff`), a priority, a period (month, quarter, year), an optional allowance in minor
  units, whether to issue it as store credit, and optional order limits. Tag and name are unique per shop.
- **AccessRule**: collections (id and title, so the admin can show them without asking Shopify), the tags that may buy
  them, an optional message with a `{product}` placeholder, on or off.
- **Employee**: email, name, the Shopify customer id once known, their tags as last seen, their group and status
  (`ACTIVE`, `INACTIVE`, `REDACTED`). Unique by email and by customer id per shop.
- **LedgerEntry**: append-only. `kind` is `SPEND` (negative), `REFUND`, `TOP_UP`, `CREDIT_ISSUED` (positive) or
  `ADJUSTMENT` (either sign); the database checks the sign. Every entry belongs to a period key (`2026-Q4`) and has
  an idempotency key unique per shop. Store credit entries carry a status: `PENDING`, `ISSUED`, `FAILED`, `UNKNOWN`.
- **AuditEvent**: who (`admin:user-…`, `webhook:orders/create`), what (`group.created`), about what, a sentence for
  people and a JSON detail.
- **WebhookDelivery**: the id of every webhook delivery applied, as the primary key.
- **DataRequest**: the JSON prepared for a `customers/data_request`.

## Allowance arithmetic

For an employee and the current period:

```
remaining = group allowance + top-ups + adjustments + refunds - spend
```

`CREDIT_ISSUED` entries do not change the remaining amount: they record that the allowance was also given as store
credit. Store credit entries that `FAILED` are left out. A group without an allowance has no cap (`remaining` is null).
When an allowance is lowered mid-period, remaining can go negative and the employee page shows it in red.

The current period comes from the shop's time zone: `periodWindowAt(now, timezone, period)` returns the key and the
UTC instants where it starts and ends. Start of day is found by searching for the first instant whose local date is
that day, which handles zones where midnight does not exist on the day clocks change.

## What the Function reads

The Function has no network access, so its input query asks Shopify for everything:

- `shop.localTime.date`: today's date in the shop's time zone, to work out the current period.
- `validation.metafield(namespace: "$app:staff-store", key: "config")`: the rules, as JSON, written by the app.
- `cart.cost.subtotalAmount`, and for the signed-in customer `hasTags(tags: $customerTags)` and
  `metafield(namespace: "$app:staff-store", key: "allowance")`.
- For each line, the product's `inCollections(ids: $collectionIds)`.

`$customerTags` and `$collectionIds` are input variables: a second JSON metafield on the validation
(`function-input`) lists the tags and collections the rules mention, at most 100 of each. Saving a group or rule that
would go over is refused in the admin.

The config (`shared/function-config.ts`, version 1):

```json
{
  "v": 1,
  "currency": "USD",
  "groups": [
    {
      "tag": "managers",
      "name": "Managers",
      "period": "QUARTER",
      "allowanceCents": 100000,
      "maxQuantityPerProduct": 5,
      "maxOrderValueCents": 80000
    }
  ],
  "rules": [
    {
      "id": "…",
      "name": "Staff uniforms",
      "collectionIds": ["gid://shopify/Collection/4101"],
      "allowedTags": ["staff", "managers"],
      "message": null
    }
  ]
}
```

The allowance metafield on a customer:

```json
{ "v": 1, "groupTag": "staff", "period": "QUARTER", "periodKey": "2026-Q4", "remainingCents": 32600, "currency": "USD" }
```

The Function uses a snapshot only when its group, period key and currency match today's; otherwise the full
allowance applies (a new period has started and no order has been placed yet).

The checks, in order (all problems are reported together):

1. **Access.** For each line whose product is in a rule's collections: the customer must be signed in and carry one
   of the rule's tags.
2. **Group.** The customer's group is the first, by priority, whose tag they carry. No group: no limits.
3. **Currency.** If the group has money limits and the cart is not in the shop's currency, checkout is blocked with a
   message saying so (amounts are not converted).
4. **Quantity.** Per product, summed over its variants.
5. **Order value.** The cart subtotal after discounts.
6. **Allowance.** The subtotal against the remaining allowance.

Errors target `$.cart`, the target Shopify documents for cart-wide validation errors, and name the product in the
message.

## Flows

### A change in the admin

1. The form is parsed with zod (`app/lib/forms.ts`); problems go back per field.
2. The service writes the change, an audit event and a config version bump in one transaction. Before the
   transaction commits, the config is rebuilt to check it still fits the Function's limits.
3. After commit, the config is pushed to the validation's metafields. If that fails, the save stands, the failure is
   logged, and the overview and settings show that the rules did not reach Shopify (_Sync now_ retries).
4. For allowance changes, the allowance snapshots of the group's employees are pushed in batches of 25.

### An order

1. `orders/create` arrives. `authenticate.webhook` checks the HMAC (401 if wrong).
2. In one transaction: insert the delivery id (a duplicate stops here), find the employee by customer id, and write a
   `SPEND` entry keyed `spend:<order id>` in the period of the order's `created_at`, in the shop's time zone. The
   amount is `current_subtotal_price_set.shop_money`: after discounts, before shipping and tax, in the shop's
   currency. An order in another currency is not counted and the audit log says so.
3. After commit, the customer's allowance snapshot is pushed, so the next checkout sees the new balance.

`orders/cancelled` writes a `REFUND` for the same amount to the same period, keyed `refund:<order id>`.

Between an order and its webhook there is a short window where a second checkout still sees the old balance. The
Function cannot close it (it has no network access); the ledger records both orders and the balance goes negative,
which the employee page shows.

### Tags changed in Shopify

`customers/update` re-reads the customer's tags. The first group by priority whose tag they carry becomes their group
(an existing group is kept while its tag is still there). A customer with no group tag loses access; one who gains a
tag joins. Deliveries can arrive out of order, so an update older than the last applied `updated_at` is ignored. An
employee imported before they had an account is linked by email.

### CSV import

1. The file (at most 1 MB, 5,000 rows) is parsed and checked: email format, known group (by name or tag), duplicates,
   customer ids. Problems are listed per line and nothing is saved.
2. On confirm, each row: find the Shopify customer (by id, by what is already known, or by exact email), or create
   it when asked; add the group's tag and remove other groups' tags; save the employee. Rows are independent: a
   failure is reported and the rest carry on.
3. One audit event for the import; snapshots pushed for everyone touched.

### Store credit

`issueGroupStoreCredit` credits each employee in a store credit group with the part of the period's allowance not yet
issued, expiring when the period ends. For each one:

1. Insert a `CREDIT_ISSUED` entry with status `PENDING`. Its idempotency key includes the amount already issued and the
   number of earlier failures, so two runs at once issue once.
2. Call `storeCreditAccountCredit` with retries on throttling only.
3. Mark the entry `ISSUED`, `FAILED` (Shopify said no) or `UNKNOWN` (no answer). An unknown entry counts as issued until
   a person checks Shopify and marks it.

Top-ups and corrections in a store credit group credit or debit the same amount.

### Install, uninstall, privacy

- First request after install: the shop row is created with the currency and time zone from Shopify.
- `app/uninstalled`: sessions deleted, the validation forgotten (Shopify removes it with the app), data kept.
- `shop/redact` (48 hours later): everything for the shop is deleted.
- `customers/redact`: name, email, tags, customer id and notes removed; audit sentences about the employee replaced;
  amounts kept.
- `customers/data_request`: a JSON copy of what the app holds is stored for the owner to download from Settings.

## Retries and throttling

`createAdminClient` sends each request and decides:

| Answer                  | Reads (`retry: 'safe'`)                             | Writes that move money or create things (`'throttle-only'`) |
| ----------------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| HTTP 429                | wait for Retry-After, retry                         | same                                                        |
| GraphQL `THROTTLED`     | wait until the bucket has the requested cost, retry | same                                                        |
| HTTP 5xx, network error | jittered backoff, retry                             | fail, outcome unknown                                       |
| GraphQL errors, 4xx     | fail                                                | fail                                                        |
| `userErrors`            | thrown as `AdminApiError` with the field and code   | same                                                        |

Up to five attempts, delays capped at 15 seconds.

## Demo mode

`DEMO_MODE=1` (set by `npm run dev:demo` and the e2e tests) replaces `authenticate.admin` with a fixed demo shop and the
Admin client's transport with the fake. It throws at startup unless `SHOPIFY_APP_URL` is a localhost address. The fake
holds its state in memory, so the demo data is seeded again on every server start (`demo-seed.server.ts`) through the
same services and webhook handlers the real app uses.
