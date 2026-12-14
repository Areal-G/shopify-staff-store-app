# shopify-staff-store-app

An embedded Shopify app for running a private store on top of a normal Shopify shop: an employee store, a trade
(B2B) price list, a uniform shop. The store owner decides who can buy which collections, how much each group may spend
per month, quarter or year, and how big an order can be. Shopify enforces it at checkout through a Function that ships
with the app, and every change and every order lands in an audit log.

- **Access by customer tag.** "Staff Uniforms only for customers tagged `staff` or `managers`". A shopper without the
  tag sees a message naming the product, written by the store if it likes ("Coffee beans 5 kg is sold to trade
  accounts only."), and cannot check out with it.
- **Allowances per group.** $500 per employee per quarter, renewing at midnight in the shop's time zone. Orders use it
  up (from the `orders/create` webhook), cancellations give it back, top-ups and corrections are one form away.
  Optionally issued as Shopify store credit that expires when the period ends.
- **Order limits.** At most 3 of a product per order, at most $300 per order, per group.
- **Employees from a CSV file.** Checked line by line before anything is saved, then linked to existing Shopify
  customers (or new ones are created) and tagged. Tagging a customer in the Shopify admin works too.
- **An audit trail.** Who changed which group or rule, which order used how much of whose allowance, which tags changed
  in Shopify. Privacy requests are handled and recorded.

![The overview of the demo store: employees, groups, spending this period and recent activity](docs/img/overview.png)

A made-up shop (Fernhill Supply Co., a café and kitchen supplier with staff and trade customers) and a fake of the
Shopify Admin API live in the repository, so the whole app runs and is tested without a Shopify account. The real path
is the official React Router app template, unchanged where it matters: `shopify app dev` works as soon as the app is
linked to a Partner account ([steps below](#install-on-a-real-store)).

## Which Shopify plans it needs

| Part                                                             | Plan                                                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The admin app, groups, allowances, the audit log, CSV import     | Any plan                                                                                                                                                                 |
| Checkout enforcement (the cart and checkout validation Function) | **Shopify Plus** for a custom app like this one. Development stores and Plus sandbox stores work for testing. If the app were listed on the Shopify App Store, any plan. |
| Store credit                                                     | Any plan where store credit is available. Shoppers must be signed in to spend it.                                                                                        |
| Customer data (names, emails, tags in webhooks and the API)      | Protected customer data access, requested in the app's settings in the Partner Dashboard (free, a form)                                                                  |

A store has room for 25 validation Functions; this app uses one.

## Run it in 2 minutes

Needs Node 22.12+ (24 recommended) and Docker.

```sh
npm install
docker compose up -d --wait   # Postgres 17 on 127.0.0.1:5442
cp .env.example .env
npm run dev:demo              # http://localhost:3000
```

`dev:demo` applies the migrations, seeds the demo shop and starts the app in demo mode: no Shopify login, the admin
pages in a frame that stands in for the Shopify admin, and an in-memory fake of the Admin API (customers, collections,
tags, metafields, the validation, store credit, rate limits). Settings has buttons to reset the demo data or start
from an empty shop.

Try:

1. **Checkout preview**: press _Check this cart_. Farah (Staff) has 4 chef jackets, a trade-only pack and a $330 cart,
   and gets the three messages a real checkout would show. Pick Marco (Trade gold) and see what changes.
2. **Groups → Add group**, then **Access rules → Add rule**, then **Import employees** with a CSV (there is a template
   to download). Everything shows up in the **Audit log**.
3. An employee's page: top up their allowance, see their orders, take their access away.

Demo mode refuses to start unless `SHOPIFY_APP_URL` is a localhost address, because it turns authentication off.

## What it looks like

|                                                                                        |                                                                                        |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| ![Groups with allowance, store credit badge and limits](docs/img/groups.png)           | ![Editing the Staff group](docs/img/group-edit.png)                                    |
| ![Access rules: collections and the tags that may buy them](docs/img/access-rules.png) | ![Employees with this period's spend and remaining allowance](docs/img/employees.png)  |
| ![An employee: allowance, history, top-up form, offboarding](docs/img/employee.png)    | ![CSV import preview with a problem on line 6](docs/img/import-preview.png)            |
| ![Checkout preview: the messages a shopper would see](docs/img/checkout-preview.png)   | ![Audit log with changes from staff and from Shopify webhooks](docs/img/audit-log.png) |

## How it fits together

```mermaid
flowchart LR
  subgraph Shopify
    Admin[Shopify admin<br/>App Bridge]
    API[Admin GraphQL API<br/>2026-10]
    Checkout[Checkout]
    Fn[Validation Function<br/>WebAssembly]
    Hooks[Webhooks]
  end
  subgraph App[React Router app]
    UI[Admin pages<br/>Polaris web components]
    Services[Services<br/>groups, rules, allowances,<br/>import, sync]
    WH[Webhook routes<br/>HMAC, once per event]
    Client[Admin client<br/>retries, throttling]
  end
  DB[(Postgres<br/>Prisma)]

  Admin --> UI --> Services
  Services --> DB
  Services --> Client --> API
  API -- metafields: rules, allowance balances --> Fn
  Checkout --> Fn
  Hooks -- orders/create, orders/cancelled,<br/>customers/update, privacy --> WH --> Services
```

The Function cannot call the app or the network at checkout, so the app writes everything it needs into Shopify ahead
of time: the rules as a JSON metafield on the validation, and each employee's remaining allowance as a JSON metafield
on their customer record. After every change and every order the app pushes the new values. More in
[docs/architecture.md](docs/architecture.md).

## Design decisions

- **One rule engine, two callers.** `extensions/staff-store-validation/src/engine.ts` is plain TypeScript over a plain
  cart. The Function's entry point maps Shopify's input onto it; the admin's checkout preview calls it directly. The
  preview cannot drift from what checkout does.
- **Money in integer minor units.** Amounts from Shopify are decimal strings and are converted as strings (no floating
  point), with the currency's own number of decimals (JPY 0, KWD 3). Typed amounts with too many decimals are refused,
  not rounded.
- **Periods in the shop's time zone.** A quarter starts at midnight on 1 January in New York, which is 05:00 UTC; an
  order placed at 23:30 on 31 March in New York belongs to Q1. The Function computes the period from Shopify's
  `shop.localTime`, so a balance from last quarter is never trusted in the new one.
- **An append-only ledger.** Spend, refunds, top-ups, corrections and store credit are rows with signed amounts (the
  database checks the sign per kind); the balance is a sum, never a column that drifts. Each row has an idempotency
  key: `spend:<order id>`, `refund:<order id>`, one per form submission.
- **Webhooks applied once.** The delivery id (`X-Shopify-Event-Id`, else `X-Shopify-Webhook-Id`) is inserted in the
  same transaction as the effect. A retry, or five copies arriving at the same moment, change nothing the second time.
  `customers/update` ignores deliveries older than the last one applied.
- **Store credit is never sent twice.** Shopify's store credit mutations take no idempotency key. The app records the
  intent first, then the outcome; after a timeout or a 5xx the entry is marked _unknown_ and a person checks Shopify
  and settles it on the employee's page. Only 429 and `THROTTLED` (where Shopify did not run the call) are retried.
- **Backoff that reads Shopify's answer.** Retry-After on 429, the cost bucket's restore rate on `THROTTLED`, jittered
  exponential backoff on 5xx and network errors for reads.
- **Fail closed when the config is broken, open when there is none.** No rules saved yet: nothing is blocked. Rules
  that cannot be read: checkout is blocked with "Checkout is unavailable right now", rather than letting a trade-only
  product through.
- **Privacy by default.** `customers/redact` removes names, emails, tags and notes but keeps the amounts (they are the
  store's books); `shop/redact` deletes everything; `customers/data_request` prepares a JSON copy for the owner.

## Install on a real store

You need a free Shopify Partner account and a development store. None of this costs anything.

1. **Partner account and store.** Sign up at [shopify.com/partners](https://www.shopify.com/partners). In the Dev
   Dashboard, create a development store (or use a Plus sandbox store).
2. **Database.** `docker compose up -d --wait` and `cp .env.example .env` as above (or point `DATABASE_URL` at any
   Postgres).
3. **Link the app.** `npm run config:link` (`shopify app config link`) and choose _Create a new app_. The CLI logs you
   in, creates the app and fills in `client_id` in `shopify.app.toml`.
4. **Protected customer data.** In the app's settings in the Partner Dashboard, request access to protected customer
   data and select name and email. Without it the customer webhooks and fields are refused.
5. **Run it.** `npm run dev` (`shopify app dev`). It builds the Function, starts a tunnel, updates the app URLs,
   applies the migrations and prints a link to install the app on the development store. Open the app in the admin.
6. **Turn checkout rules on.** In the app: create a group and a rule, then Settings → _Turn checkout rules on_. This
   creates the validation for the deployed Function and sends it the rules. Try a checkout as a tagged and an
   untagged customer.
7. **Deploy.** Host the app anywhere that runs Node 22+ and has Postgres (the `Dockerfile` is the template's; it runs
   the migrations on start). Set `SHOPIFY_APP_URL`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SCOPES` and
   `DATABASE_URL`, then `npm run deploy` (`shopify app deploy`) to release the Function, the webhooks and the scopes.

The app asks for these scopes: `read_customers`, `write_customers` (tags, metafields, creating employees),
`read_orders`, `read_products`, `read_validations`, `write_validations`,
`read_store_credit_accounts`, `write_store_credit_account_transactions`.

## Running the tests

```sh
npm test                  # unit: money, periods and time zones, allowance math, CSV, rule engine (76)
npm run test:function     # the compiled WebAssembly on 17 cart fixtures, in Shopify's function runner (17)
npm run test:integration  # Postgres + fake Admin API + signed webhooks (60)
npm run test:e2e          # Playwright on demo mode (6)
npm run typecheck && npm run lint && npm run format:check
```

- **Unit** tests cover integer money (rounding, 0- and 3-decimal currencies, limits), period keys and where periods start
  in nine time zones, including a DST gap at midnight and a +13:45 offset, the allowance arithmetic, the CSV parser (quotes, BOM, CRLF,
  duplicates, unknown groups) and the rule engine on every message it can produce.
- **Function** tests build `extensions/staff-store-validation` with the Shopify CLI (offline, no login) and run each
  fixture through `function-runner`: allowed carts, blocked carts, a guest, a customer in two groups, the same product in two
  variants, custom merchandise, an allowance from last quarter, a cart in another currency, a missing and a broken
  config.
- **Integration** tests run against a real Postgres (`staffstore_test`, created on first run). Webhooks go through the
  real route handlers with an HMAC computed the way Shopify does: a wrong signature gets 401, a redelivery and five
  concurrent copies are applied once, an old `customers/update` loses to a newer one. The Admin client is tested against
  the fake on 429 with Retry-After, `THROTTLED` with the cost bucket, 5xx, network errors and a burst of 300 calls. Store
  credit is tested for the timeout case (marked unknown, not sent twice).
- **End-to-end** tests build the app, start it in demo mode on port 3100 and drive Chromium: create a group, add a
  rule, import a CSV, read the audit log; a CSV with problems; field errors; the checkout preview; a top-up; turning
  checkout rules off. Polaris and the fonts load from Shopify's CDN once and are cached in `e2e/.cache`, so later runs
  are offline. `npm run screenshots` writes the images in `docs/img`.

CI runs all of it on every push ([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## What is real and what is a stand-in

| Real                                                                                           | Stand-in in demo mode and tests                                                                                              |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Shopify's React Router template, `authenticate.admin`, App Bridge, session storage in Postgres | Demo mode skips authentication (localhost only) and draws its own frame instead of the Shopify admin                         |
| Webhook HMAC verification (`authenticate.webhook`)                                             | Tests sign requests with a test secret                                                                                       |
| The Function, compiled to WebAssembly and run by Shopify's function runner                     | Checkout itself; the admin's checkout preview runs the same engine                                                           |
| Every Admin GraphQL operation, validated against the 2026-10 schema with codegen               | `app/services/fake-admin`: answers the same operations from memory, with Shopify's cost-based throttling and its user errors |
| Postgres and Prisma migrations                                                                 | —                                                                                                                            |

## Layout

```
app/
  routes/                 admin pages (app.*), webhook routes (webhooks.*), auth from the template
  services/               groups, allowances and store credit, employees and import, sync to Shopify,
                          webhooks, privacy, audit; admin-client (retries) and admin-operations (GraphQL)
  services/fake-admin/    the fake Admin API and the demo shop
  lib/                    pure helpers: time zones, allowance math, CSV, forms, the Function's config
  components/             demo frame, download button
extensions/staff-store-validation/
  src/engine.ts           the rules: access, limits, allowance
  src/*.graphql           the Function's input query
  tests/                  fixtures, engine tests, WebAssembly tests
shared/                   money, periods and the config format, used by the app and the Function
prisma/                   schema and migrations
test/                     unit and integration tests
e2e/                      Playwright tests and screenshots
docs/                     architecture, runbook, screenshots
```

More: [docs/architecture.md](docs/architecture.md) for the data model and each flow, [docs/runbook.md](docs/runbook.md)
for operating it.
