# Architecture

## Pieces

| Piece               | Where                                     | What it does                                                                                                                                 |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Admin pages         | `app/routes/app.*.tsx`                    | Thin routes: a page service loads the data, components in `app/components/` draw it with the tokens in `app/styles/app.css`; App Bridge nav  |
| App proxy routes    | `app/routes/proxy.*.tsx`                  | Answer the theme blocks for the signed-in customer: allowance, bag check, whether a product is theirs to buy                                 |
| Theme blocks        | `extensions/staff-store-theme/`           | Account, cart and embed blocks with one shared script; they read the app proxy and render with plain DOM text                                |
| Services            | `app/services/*.server.ts`                | Everything that changes data: groups and rules, employees and import, allowances and store credit, sync to Shopify, webhooks, privacy, audit |
| Admin client        | `app/services/admin-client.server.ts`     | Wraps `admin.graphql`: retries, throttling, typed results, user errors as exceptions                                                         |
| Admin operations    | `app/services/admin-operations.server.ts` | Every GraphQL document the app sends, checked against the 2026-10 schema by codegen (`app/types/`)                                           |
| In-memory Admin API | `app/services/memory-admin/`              | The same operations answered from memory, with a cost bucket; used by demo mode and the tests                                                |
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
- **WebhookDelivery**: `<topic>:<event or webhook id>` of every delivery applied, as the primary key.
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
5. **Order value.** Shopify's cart subtotal: after line discounts, before order-level discount codes, shipping and
   tax. (The ledger records the order after every discount, so a discount code can make a blocked cart fit; see Known
   limits in the README.)
6. **Allowance.** The subtotal against the remaining allowance.

Errors target `$.cart`, the target Shopify documents for cart-wide validation errors, and name the product in the
message.

## Flows

### A change in the admin

1. The form is parsed with zod (`app/lib/forms.ts`); problems go back per field.
2. The service writes the change, an audit event and a config version bump in one transaction. Before the
   transaction commits, the config is rebuilt to check it still fits the Function's limits.
3. After commit, the config is pushed to the validation's metafields. The push reads the config version again
   afterwards and sends the rules once more if another save landed meanwhile. If it fails, the save stands, the
   failure is logged, and the overview and Settings show that the rules did not reach Shopify (_Sync now_ retries).
4. Group changes re-check every employee's group (see below); allowance changes push the snapshots of the group's
   employees in batches of 25. A new group, or a group with a new tag, also looks up the Shopify customers who already
   carry the tag and adds them.

### An order

1. `orders/create` arrives. `receiveWebhook` refuses bodies over 5 MB, `authenticate.webhook` checks the HMAC (401
   if wrong), and the topic header must be the route's own (400 otherwise).
2. In one transaction: insert the delivery id (a duplicate stops here), find the employee by customer id, and write a
   `SPEND` entry keyed `spend:<order id>` in the period of the order's `created_at`, in the shop's time zone. The
   amount is `current_subtotal_price_set.shop_money`: after discounts, before shipping and tax, in the shop's
   currency. An order in another currency is not counted and the audit log says so.
3. After commit, the customer's allowance snapshot is pushed, so the next checkout sees the new balance. The push
   reads the ledger again afterwards and writes once more if another order changed it meanwhile. A push that fails
   sets a flag the overview shows until _Sync now_ sends every balance again.

`orders/cancelled` writes a `REFUND` for the same amount to the same period, keyed `refund:<order id>`.

Between an order and its webhook there is a short window where a second checkout still sees the old balance. The
Function cannot close it (it has no network access); the ledger records both orders and the balance goes negative,
which the employee page shows.

### Which group an employee is in

The Function decides from the customer's live tags: the first group by priority whose tag they carry. The app must
agree, or spend would be counted against one group while checkout applies another, so `membership.server.ts` applies
the same rule to the tags last seen from Shopify whenever something changes:

- `customers/create` and `customers/update` store the tags and re-check the group. A customer with no group tag
  loses access (their last group stays on record); one who gains a tag joins. Deliveries can arrive out of order, so
  an update older than the last applied `updated_at` is ignored.
- Creating a group, changing a priority or deleting a group re-checks every employee. On delete, employees who carry
  another group's tag move to it; the others lose access.
- An employee imported before they had an account is linked by email, but only when Shopify says the customer
  confirmed the address (`verified_email`). An email that belongs to another employee stays with them.
- A group's period cannot change in the middle of a period that already has entries: the spend would be split across
  two period keys.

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
3. Mark the entry `ISSUED`, `FAILED` (Shopify said no) or `UNKNOWN` (no answer), only if it is still `PENDING`. An
   unknown entry counts as issued until a person checks Shopify and marks it. A person can settle an `UNKNOWN` entry,
   or a `PENDING` one older than ten minutes (the app may still be waiting for Shopify before that); each entry is
   settled once, and the employee's balance is sent to Shopify again.

Top-ups and corrections in a store credit group credit or debit the same amount.

### Install, uninstall, privacy

- First request after install: the shop row is created with the currency and time zone from Shopify. `shop/update`
  keeps them current and sends the rules and every balance again when either changes.
- `app/uninstalled`: sessions deleted, the validation forgotten (Shopify removes it with the app), data kept.
- `shop/redact` (48 hours later): everything for the shop is deleted, but only if the shop is uninstalled.
- `customers/redact`: name, email, tags and notes removed; the customer id replaced by a one-way hash, so a later
  `customers/update` for the same person is ignored; audit sentences about the employee replaced; earlier data
  request copies deleted; amounts kept.
- The privacy routes also check that the shop named in the signed body is the shop in the header.
- `customers/data_request`: a JSON copy of what the app holds is stored for the owner to download from Settings.

## Retries and throttling

`createAdminClient` sends each request and decides:

| Answer                  | Reads (`retry: 'safe'`)                                      | Writes that move money or create things (`'throttle-only'`) |
| ----------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| HTTP 429                | wait for Retry-After, retry                                  | same                                                        |
| GraphQL `THROTTLED`     | wait until the bucket has the requested cost, retry          | same                                                        |
| HTTP 5xx, network error | jittered backoff, retry                                      | fail, outcome unknown                                       |
| HTTP 401, redirect      | passed on to React Router (App Bridge refreshes the session) | same                                                        |
| GraphQL errors, 4xx     | fail                                                         | fail                                                        |
| `userErrors`            | thrown as `AdminApiError` with the field and code            | same                                                        |

Up to five attempts, delays capped at 15 seconds. In a request, `admin.graphql` from shopify-app-react-router throws
a `Response` for HTTP errors; `shopifyTransport` maps its status and Retry-After onto the table above.

## Demo mode

`DEMO_MODE=1` (set by `npm run dev:demo` and the e2e tests) replaces `authenticate.admin` with a fixed demo shop and the
Admin client's transport with the in-memory Admin API. It throws at startup unless `SHOPIFY_APP_URL` is a localhost address and,
for a production build, the server is bound to 127.0.0.1 (`npm run start:demo` sets `HOST`). Without a
`SHOPIFY_API_SECRET` it signs nothing it can verify: the webhook secret is random per process. The
in-memory Admin API holds its state in memory, so the demo data is seeded again on every server start (`demo-seed.server.ts`) through the
same services and webhook handlers the real app uses.

`DEMO_PUBLIC=true` is the same demo on a public address, for the hosted live demo (`demo-mode.server.ts` has both
checks). In exchange it refuses to start when `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` or `DATABASE_URL` is set, keeps
no sessions, answers 404 on the login routes, and:

- **Database in memory.** `db.server.ts` gives Prisma a PGlite driver adapter (`demo-database.server.ts`): Postgres
  compiled to WebAssembly in the server's memory, with the migrations bundled at build time. New rows get counted
  ids instead of random cuids, so every server instance seeds the same ids and links work on all of them.
- **One gate.** Root middleware (`public-demo.server.ts`) sends every request through `DemoGate`: the first request
  after a cold start seeds the sample shop once, however many arrive together; after an hour or 500 changes the next
  request starts it again; Settings' reset buttons queue at the same gate. A reset waits for the requests inside
  (up to 10 seconds) and holds new ones until it is done.
- **Nothing leaves.** Emails are never handed to a sender in demo mode, and `fetch` to any host but this machine
  fails (`outbound-guard.server.ts`).
- **Bounded.** At most 20 groups, 30 rules, 500 employees and 200 rows per import (`demo-limits.server.ts`), and
  headers for a public site on every response (no framing: the demo draws its own frame, `DemoShell`).
