# shopify-staff-store-app

An embedded Shopify app for running a private store on top of a normal Shopify shop: an employee store, a trade
(B2B) price list, a uniform shop. The store owner decides who can buy which collections, how much each group may spend
per month, quarter or year, and how big an order can be. Shopify enforces it at checkout through a Function that ships
with the app, and every change and every order lands in an audit log.

- **Access by customer tag.** "Only Staff and Managers can buy from Staff Uniforms", written and read as a sentence.
  A shopper without the tag sees a message naming the product, in the store's own words if it likes, and cannot check
  out with it. A rule can also hide _Add to cart_ on the product page, or allow at most a number of items per order.
- **Allowances per group.** $500 per employee per quarter, renewing at midnight in the shop's time zone, or a month, a
  year, or never. Quarters can start in January, February or March. Orders use it up (from the `orders/create`
  webhook), cancellations give it back, refunds too if the store wants. Top-ups and corrections are one form away and
  can be undone. Optionally issued as Shopify store credit that expires when the period ends.
- **Order limits.** At most 3 of a product per order, at most $300 per order, at most 2 orders a quarter, per group.
- **Checkout does what you choose.** _Block_ stops a cart that breaks a rule, _Warn only_ lets it through and logs it
  (a trial week before blocking), _Off_ keeps the rules without checking them.
- **Employees from a CSV file.** Upload, check, done: every row is checked before anything is saved, a row with a
  problem is fixed in place, existing Shopify customers are linked (or new ones created) and tagged, and the whole
  import can be undone for 24 hours. Tagging a customer in the Shopify admin works too.
- **An audit trail.** Who changed which group or rule, which order used how much of whose allowance, which tags changed
  in Shopify, which emails went out. Filter by day, person or kind, export it as CSV, undo a top-up from it. Privacy
  requests are handled and recorded, and Settings exports all the data as a ZIP of CSV files.
- **Blocks for the shop's theme.** "My staff allowance" on the customer account page (balance, perks, history), "Paid
  from your allowance" in the cart, and an embed that hides _Add to cart_ from shoppers outside the group and shows a
  "$177 to spend" pill to staff. [More below](#theme-blocks).

![The overview of the demo store: what needs attention, employees, spending by month, groups and recent activity](docs/img/overview.png)

Demo mode runs the app against a sample shop (Fernhill Supply Co., a café and kitchen supplier with staff and trade
customers) with a built-in, in-memory version of the Admin API (same operations, same throttling and errors), so it can
be tried and tested without a Shopify store. The real path
is the official React Router app template, unchanged where it matters: `shopify app dev` works as soon as the app is
linked to an app in the Dev Dashboard ([steps below](#install-on-a-real-store)).

## Live demo

**[fernhill-store.arealjagema.com](https://fernhill-store.arealjagema.com)** opens the admin pages on the sample shop. No
sign-up and no Shopify account: it is this app in its public demo mode (`DEMO_PUBLIC=true`).

- **View store** in the top bar opens the shop itself, as staff see it: the Fernhill theme's demo at
  [fernhill.arealjagema.com](https://fernhill.arealjagema.com), where the allowances set here are spent.
- **Everyone starts from the same sample shop.** Your changes stay for up to an hour, then the shop starts again on its
  own. Settings → _Reset the sample data_ starts it again at once.
- **Nothing leaves the app.** It is not connected to any Shopify store: the Admin API it calls runs inside the app.
  Emails stay in the outbox and are never sent, and the server refuses any request to another site.
- **Nothing behind it.** Its database lives in the server's memory, and it refuses to start if a Shopify app key, an
  app secret or a database address is set, so it cannot reach a real store or real data.
- **Room for everyone.** At most 20 groups, 30 access rules, 500 employees and 200 rows per import; after 500 changes
  the shop starts again sooner.

How it is hosted (Vercel, no database account): [docs/runbook.md](docs/runbook.md#public-demo-on-vercel).

## Which Shopify plans it needs

| Part                                                             | Plan                                                                                                                                                                     |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The admin app, groups, allowances, the audit log, CSV import     | Any plan                                                                                                                                                                 |
| Checkout enforcement (the cart and checkout validation Function) | **Shopify Plus** for a custom app like this one. Development stores and Plus sandbox stores work for testing. If the app were listed on the Shopify App Store, any plan. |
| Store credit                                                     | Any plan where store credit is available. Shoppers must be signed in to spend it.                                                                                        |
| Customer data (names, emails, tags in webhooks and the API)      | Protected customer data access: for a custom app, enabled in the Dev Dashboard and granted at once                                                                       |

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
pages in a frame that stands in for the Shopify admin, and the in-memory Admin API (customers, collections,
tags, metafields, the validation, store credit, rate limits). Settings has buttons to reset the demo data or start
from an empty store.

Try:

1. **Checkout preview** opens on Priya Shah (Staff) with 4 chef jackets, a trade-only pack and a $330 cart: three
   problems, each with its fix, and the messages she would see at checkout. Press a fix, change a quantity, or
   _Change shopper_ to Marco (Trade gold) and see what changes. The cart is kept in the address, so _Copy link_ shares
   it.
2. **Overview → Needs your attention**: follow a row to the employees it is about.
3. **Groups → Add group**, then **Access rules → Add rule**, then **Import employees** with a CSV (there is a template
   to download). Everything shows up in the **Audit log**, where a top-up can be undone.
4. **An employee's page**: top up their allowance, undo it, see their orders, take their access away.
5. **Settings**: switch checkout to _Warn only_ or _Off_, change the quarter's first month, edit the checkout
   messages, or export all the data. _Start with an empty store_ shows the setup guide.

**Emails.** Welcome and low-balance emails are written to an outbox table and appear in the audit log as "Email queued
(not sent in demo)". The app ships without an email provider; `setEmailSender` in `app/services/email.server.ts` plugs
one in, and from then on queued emails are sent and the log says so.

Demo mode refuses to start unless `SHOPIFY_APP_URL` is a localhost address, because it turns authentication off. The
one exception is the [public demo](#live-demo) (`DEMO_PUBLIC=true`), which has nothing real behind it:
`npm run build && npm run start:public-demo` runs it on http://localhost:3000 without Docker.

## What it looks like

|                                                                                           |                                                                                                          |
| ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| ![The setup guide of a new store, three of five steps done](docs/img/setup-guide.png)     | ![Groups with allowance, limits and how much of it is used](docs/img/groups.png)                         |
| ![Editing the Staff group](docs/img/group-edit.png)                                       | ![Access rules as sentences with on and off switches](docs/img/access-rules.png)                         |
| ![Employees with this period's spend and remaining allowance](docs/img/employees.png)     | ![An employee: allowance by order, history, top-up form](docs/img/employee.png)                          |
| ![CSV import: rows to fix in place before anything is saved](docs/img/import-preview.png) | ![Checkout preview: each problem with its fix, and what the shopper sees](docs/img/checkout-preview.png) |
| ![Audit log grouped by day, with filters and export](docs/img/audit-log.png)              | ![Settings: what checkout does, periods, staff emails and data](docs/img/settings.png)                   |

<img src="docs/img/mobile.png" alt="The overview on a phone" width="260" align="right">

On a phone the frame shows a menu button, the page tabs scroll sideways and the cards stack.

The three images in [docs/portfolio](docs/portfolio) are the same screens framed as slides.

<br clear="right">

## Theme blocks

`extensions/staff-store-theme` is a theme app extension. A store adds its blocks in the theme editor; they are written
for any Online Store 2.0 theme and take the theme's fonts and colours, with one accent colour setting.
`fernhill-theme`, a separate repository, is a full reference shop built around them.

The blocks work on the home page too: _My staff allowance_ can go in any section, and its compact layout is a small
"Team store: $177 left to spend" card with a link to the staff collection, for a hero or a team band. Like the full
card, it renders nothing for shoppers who are not staff.

| Block                    | Where                | What it shows                                                                          |
| ------------------------ | -------------------- | -------------------------------------------------------------------------------------- |
| My staff allowance       | Account page, or any | What is left this period, the bar with its Low or Over word, perks, the last 5 entries |
| Paid from your allowance | Cart                 | How much of the bag the allowance pays and what is left after the order                |
| Staff Store (app embed)  | Every page           | Hides _Add to cart_ on staff-only products for other shoppers; a "to spend" pill       |

![The account and cart blocks in a stand-in shop, for Hana Kim of the Staff group](docs/img/theme-blocks.png)

The blocks read their data from the app through Shopify's app proxy (`/apps/staff-store/allowance` and
`/apps/staff-store/access`), which signs each request and adds the signed-in customer; the app checks the signature
and answers only for that customer. Nothing is shown to a signed-out shopper, nor to a customer outside every group.
Settings says whether the account block is in the live theme (`read_themes`), and its _Balance on the account page_
switch hides the balance in the account page, the cart and the pill without editing the theme (staff-only products
stay hidden from other shoppers: that is a rule, not a balance). The blocks work with classic customer accounts (new customer
accounts would need a customer account extension instead), their text is in English, and the cart block checks the
cart when the page loads.

## How it fits together

```mermaid
flowchart LR
  subgraph Shopify
    Admin[Shopify admin<br/>App Bridge]
    API[Admin GraphQL API<br/>2026-10]
    Checkout[Checkout]
    Fn[Validation Function<br/>WebAssembly]
    Hooks[Webhooks]
    Theme[Theme blocks<br/>account, cart, embed]
  end
  subgraph App[React Router app]
    UI[Admin pages<br/>React, Polaris design tokens]
    Proxy[App proxy routes<br/>signed, one customer]
    Services[Services<br/>groups, rules, allowances,<br/>import, sync]
    WH[Webhook routes<br/>HMAC, once per event]
    Client[Admin client<br/>retries, throttling]
  end
  DB[(Postgres<br/>Prisma)]

  Admin --> UI --> Services
  Theme -- /apps/staff-store --> Proxy --> Services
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

## Engineering choices

- **One rule engine, two callers.** `extensions/staff-store-theme/
blocks/                 account, cart and embed blocks (Liquid)
assets/                 the script and stylesheet they share
extensions/staff-store-validation/src/engine.ts` is plain TypeScript over a plain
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
- **Webhooks applied once.** The topic and delivery id (`X-Shopify-Event-Id`, else `X-Shopify-Webhook-Id`) are
  inserted in the same transaction as the effect. A retry, or five copies arriving at the same moment, change nothing
  the second time. `customers/update` ignores deliveries older than the last one applied.
- **More than the HMAC.** Shopify signs the body only, so each route also checks the topic header against its own
  topic, the privacy routes check the shop named inside the signed body, bodies over 5 MB are refused before they are
  read, and `shop/redact` never deletes a shop that is still installed.
- **The same group as checkout.** The Function picks a customer's group from their live tags: the first by priority.
  The app makes the same choice whenever tags, priorities or groups change, so spend is always counted against the
  group checkout applies. A new group picks up the customers who already carry its tag.
- **Store credit is never sent twice.** Shopify's store credit mutations take no idempotency key. The app records the
  intent first, then the outcome; after a timeout or a 5xx the entry is marked _unknown_ and a person checks Shopify
  and settles it on the employee's page (once, and never while the app may still be waiting for Shopify). Only 429 and
  `THROTTLED` (where Shopify did not run the call) are retried.
- **The latest balance wins.** Two orders close together push balances in parallel; after writing, the app reads the
  ledger again and writes once more if it moved, so an older balance never stays at checkout. The same holds for the
  rules. A push that fails is flagged on the overview until _Sync now_ succeeds.
- **Backoff that reads Shopify's answer.** Retry-After on 429, the cost bucket's restore rate on `THROTTLED`, jittered
  exponential backoff on 5xx and network errors for reads.
- **Fail closed when the config is broken, open when there is none.** No rules saved yet: nothing is blocked. Rules
  that cannot be read: checkout is blocked with "Checkout is unavailable right now", rather than letting a trade-only
  product through.
- **Privacy by default.** `customers/redact` removes names, emails, tags, notes and earlier data copies but keeps the
  amounts (they are the store's books), with only a hash of the customer id so a later webhook cannot bring the person
  back; `shop/redact` deletes everything; `customers/data_request` prepares a JSON copy for the owner.
- **No borrowed identities.** An employee is linked to a Shopify customer by email only once that customer confirmed
  the address; anyone can sign up on a storefront with a colleague's email.

## Install on a real store

You need a free Shopify Partner account and a development store. None of this costs anything.

1. **Partner account and store.** Sign up at [shopify.com/partners](https://www.shopify.com/partners). In the Dev
   Dashboard, create a development store (or use a Plus sandbox store).
2. **Database.** `docker compose up -d --wait` and `cp .env.example .env` as above (or point `DATABASE_URL` at any
   Postgres).
3. **Link the app.** `npm run config:link` (`shopify app config link`) and choose _Create a new app_. The CLI logs you
   in, creates the app in the Dev Dashboard and fills in `client_id` in `shopify.app.toml`.
4. **Protected customer data.** In the Dev Dashboard, open the app → Settings → Access requests → Protected customer
   data → Manage. Select the data, then the Name and Email fields, and save. Without it the customer webhooks and fields
   are refused.
5. **Run it.** `npm run dev` (`shopify app dev`). It builds the Function, starts a tunnel, updates the app URLs,
   applies the migrations and prints a link to install the app on the development store. Open the app in the admin.
6. **Turn checkout rules on.** In the app: create a group and a rule, then Settings → _Turn checkout rules on_. This
   creates the validation for the app's Function and sends it the rules. Try a checkout as a tagged and an untagged
   customer.
7. **Deploy.** Host the app anywhere that runs Node 22.12+ and has Postgres (the `Dockerfile` runs the migrations on
   start). In `shopify.app.toml`, set `application_url` to the host's URL and `redirect_urls` to
   `<url>/auth/callback` (they are placeholders until then). Set `SHOPIFY_APP_URL`, `SHOPIFY_API_KEY`,
   `SHOPIFY_API_SECRET` (`npm run env -- show` prints them), `SCOPES` and `DATABASE_URL` on the host, then
   `npm run deploy` (`shopify app deploy`) to release the Function, the webhooks and the scopes. To install it on a
   live Plus store, choose custom distribution for the app in the Dev Dashboard and open the install link it gives.

The app asks for these scopes: `read_customers`, `write_customers` (tags, metafields, creating employees),
`read_orders`, `read_products`, `read_themes` (Settings checks that the account block is in the theme),
`read_validations`, `write_validations`, `read_store_credit_accounts`, `write_store_credit_account_transactions`.

## Running the tests

```sh
npm test                  # unit: money, periods and time zones, allowance math, CSV, rule engine (206)
npm run test:function     # the compiled WebAssembly on cart fixtures, in Shopify's function runner (53)
npm run test:integration  # Postgres + in-memory Admin API + signed webhooks (170)
npm run test:e2e          # Playwright on demo mode, admin pages and theme blocks (11)
npm run test:e2e:public   # Playwright on the public demo's production build (4)
npm run typecheck && npm run lint && npm run format:check
```

- **Unit** tests cover integer money (rounding, 0- and 3-decimal currencies, limits), period keys and where periods start
  in nine time zones, including a DST gap at midnight and a +13:45 offset, the allowance arithmetic, the CSV parser (quotes, BOM, CRLF,
  duplicates, unknown groups), the guard that keeps demo mode on localhost (and the public demo away from real keys and
  databases), the public demo's in-memory database, its seed and hourly reset, and the rule engine on each kind of checkout
  message.
- **Function** tests build `extensions/staff-store-validation` with the Shopify CLI (no login; the first run downloads
  Shopify's function runner and Javy) and run each
  fixture through `function-runner`: allowed carts, blocked carts, a guest, a customer in two groups, the same product in two
  variants, custom merchandise, an allowance from last quarter, from another group or in another currency, a cart in
  another currency, a missing and a broken config.
- **Integration** tests run against a real Postgres (`staffstore_test`, created on first run). Webhooks go through the
  real route handlers with an HMAC computed the way Shopify does: a wrong signature gets 401, a body sent to another
  topic's route 400, a redelivery and five concurrent copies are applied once, an old `customers/update` loses to a
  newer one, an unconfirmed email links nobody, a redacted customer stays redacted. The Admin client is tested on 429
  with Retry-After, `THROTTLED` with the cost bucket, 5xx, network errors, a burst of 300 calls, and the `Response`
  objects the Shopify library throws. Store credit is tested for the timeout case (marked unknown, not sent twice) and
  for settling it by hand. They run on a fixed date, so they pass on any day.
- **End-to-end** tests build the app, start it in demo mode on port 3100 with its own database (`staffstore_e2e`, which
  each test resets) and drive Chromium: create a group, add a rule, import a CSV, read the audit log; an import row
  fixed in place; field errors; the checkout preview; a top-up; turning checkout rules off. The theme blocks run in a
  stand-in shop that Playwright serves, with the app proxy forwarded to the app: a staff member's account page and
  cart, a signed-out shopper, and a product only staff may buy. The font loads from Shopify's CDN and is cached in
  `e2e/.cache` for a week, so later runs work offline. `npm run screenshots` writes the images in `docs/img` and the
  slides in `docs/portfolio`; it runs the Vitest suites first to count them for the last slide.
- **Public demo** tests start the production build with `DEMO_PUBLIC=true` on a public address, with no database and no
  Shopify keys, and open every page; a group and an import stay until Settings resets the data, and the links still work
  after it. A watcher loaded into the server records every connection it opens: the test expects none.

CI runs all of it on pull requests and pushes to `main`, and checks that the migrations match the Prisma schema
([.github/workflows/ci.yml](.github/workflows/ci.yml)).

## Known limits

- **Discounts.** Checkout compares Shopify's cart subtotal (after line discounts, before order-level discount codes)
  with the limits; the ledger records what the order actually cost after every discount. A discount code can make a
  cart that checkout blocks cost less than the remaining allowance.
- **Returns.** Cancelling an order gives its amount back. Refunds, returns and order edits do not; use a correction on
  the employee's page.
- **Between an order and its webhook** a second checkout still sees the old balance (the Function cannot call the app).
  Both orders are recorded and the balance can go below zero, which the employee page shows.
- **Function API version.** The Function uses the 2026-07 Function API, the schema the CLI fetched when it was set up;
  `shopify app function schema` (needs a login) updates it.
- **Tags** are kept lowercase. Shopify treats tags case-insensitively in the admin; a check with a mixed-case tag at a
  real checkout is on the list of things to try on a development store.

## What is real and what is a stand-in

| Real                                                                                           | Stand-in in demo mode and tests                                                                                                    |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Shopify's React Router template, `authenticate.admin`, App Bridge, session storage in Postgres | Demo mode skips authentication (localhost only, or the public demo) and draws its own frame instead of the Shopify admin           |
| Webhook HMAC verification (`authenticate.webhook`)                                             | Tests sign requests with a test secret                                                                                             |
| The Function, compiled to WebAssembly and run by Shopify's function runner                     | Checkout itself; the admin's checkout preview runs the same engine                                                                 |
| Every Admin GraphQL operation, validated against the 2026-10 schema with codegen               | `app/services/memory-admin`: answers the same operations from memory, with Shopify's cost-based throttling and its user errors     |
| Postgres and Prisma migrations                                                                 | The public demo runs the same migrations on PGlite (Postgres in WebAssembly), in memory                                            |
| The theme blocks and the app proxy's signature check                                           | The browser tests serve the blocks from a stand-in shop in demo mode; the integration tests sign proxy requests with a test secret |
| Emails written to the outbox and the audit log                                                 | No email provider: emails stay queued until one is plugged in                                                                      |

## Layout

```
app/
  routes/                 admin pages (app.*), webhook routes (webhooks.*), auth from the template
  services/               groups, membership (which group), allowances and store credit, employees and
                          import, sync to Shopify, webhooks, privacy, audit; admin-client (retries) and
                          admin-operations (GraphQL)
  services/memory-admin/  the in-memory Admin API and the demo shop
  lib/                    pure helpers: time zones, allowance math, CSV, forms, the Function's config
  components/             shared UI (ui.tsx), demo frame, and one folder of cards per page
  styles/app.css          the design tokens and every class the pages use
extensions/staff-store-validation/
  src/engine.ts           the rules: access, limits, allowance
  src/*.graphql           the Function's input query
  tests/                  fixtures, engine tests, WebAssembly tests
shared/                   money, periods and the config format, used by the app and the Function
prisma/                   schema and migrations
test/                     unit and integration tests
e2e/                      Playwright tests and screenshots
docs/                     architecture, runbook, screenshots, portfolio slides
```

More: [docs/architecture.md](docs/architecture.md) for the data model and each flow, [docs/runbook.md](docs/runbook.md)
for operating it.
