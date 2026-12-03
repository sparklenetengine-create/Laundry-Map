# Laundry Map

**Neighborhood laundry, from pickup to doorstep.**

Laundry Map is a multi-persona laundry marketplace for the Karu–Mararaba–Nyanya–Lugbe–Utako–Garki–Wuse–Maitama–Kubwa–Gwarinpa corridor in Nigeria. Customers choose local laundry services and arrange pickup and delivery. Vendors accept and process orders. Couriers handle both delivery legs with live order tracking.

This repository is an npm-workspaces monorepo. It includes a Next.js Progressive Web App, an Express and Socket.IO API, PostgreSQL with PostGIS, Redis, Docker Compose, and a GitHub Codespaces development container.

> **Deployment status:** Production startup now requires externally managed secrets, HTTPS public origins, TLS PostgreSQL, and authenticated TLS Redis. Validate migrations, provider webhooks, backups, and proxy behavior against the actual managed services in staging before handling live orders.

## Contents

- [Capabilities](#capabilities)
- [System Architecture](#system-architecture)
- [Order Lifecycle](#order-lifecycle)
- [Technology and Repository Layout](#technology-and-repository-layout)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Personas and Workflows](#personas-and-workflows)
- [API Reference](#api-reference)
- [Real-Time Events](#real-time-events)
- [Data and Performance](#data-and-performance)
- [Security and Payments](#security-and-payments)
- [Testing and Quality](#testing-and-quality)
- [Partner Provisioning](#partner-provisioning)
- [Production Deployment (Vercel + Render + Custom Domains)](#production-deployment-vercel--render--custom-domains)
- [Production Readiness](#production-readiness)
- [Current Boundaries](#current-boundaries)

## Capabilities

- Dedicated, role-protected customer, vendor, courier, and operations portals at `/portal/customer`, `/portal/vendor`, `/portal/courier`, and `/portal/admin`; `/` is a public portal-entry page with address/corridor preview.
- Wash & Fold, Dry Cleaning, Ironing, Express 6h, Duvet & Bedding, and Ironing Only with vendor-specific NGN catalog pricing and quantities.
- Nearby vendor search uses live PostGIS records; production migrations do not seed sample partners or accounts.
- Interactive zone-focused map for Karu, Mararaba, Nyanya, Lugbe, Utako, Garki, Wuse, Maitama, Kubwa, Gwarinpa, Nasarawa, and Abuja, with live vendor prices and subscribed courier locations.
- Transactional order creation, status history, server-calculated commission, and row-locked state transitions.
- Paystack and Flutterwave checkout initialization with signed, idempotent webhooks and payment-reconciliation logging.
- Two-minute vendor acceptance window with automatic expiry, first-come courier assignment, dual-leg routing, and customer delivery-code verification.
- Operations-only refund confirmation for paid orders awaiting reconciliation, with a transactional audit record.
- Admin sign-in and portal routes are excluded from indexing. Admin APIs verify the JWT `ADMIN` role on every request.
- Operations tools for platform metrics, account search/status, vendor approval/operating hours/catalog prices, courier verification/availability, order/refund review, and corridor settings.
- Vendor storefront capacity controls and self-managed rate cards; courier online/offline and persisted location controls with role-specific payout ledgers.
- Protected operations tools for manual courier assignment, payment webhook/reconciliation logs, and dispute resolution.
- JWT-authenticated Socket.IO events with Redis adapter support for multi-instance fan-out.
- Opt-in courier location sharing persisted through REST and broadcast through Socket.IO, with periodic REST polling fallback and an offline-resilient PWA shell.
- Plus Jakarta Sans, Inter, and JetBrains Mono typography with tabular numeric display for prices, IDs, distances, and timers.
- Customer, vendor, and courier registration through the role-aware account form; vendors and couriers remain gated until operations approval.

## System Architecture

```mermaid
flowchart LR
  subgraph Clients[Client applications]
    Customer[Customer PWA]
    Vendor[Vendor workspace]
    Courier[Courier workspace]
  end

  subgraph Application[Application services]
    Web[Next.js App Router]
    API[Express REST API]
    Realtime[Socket.IO]
  end

  subgraph Data[Data services]
    DB[(PostgreSQL + PostGIS)]
    Cache[(Redis)]
  end

  Paystack[Paystack]
  Flutterwave[Flutterwave]

  Customer --> Web
  Vendor --> Web
  Courier --> Web
  Web -->|HTTPS JSON and JWT| API
  Web <-->|JWT-authenticated events| Realtime
  Realtime --- API
  API -->|Transactions and geospatial queries| DB
  API <-->|Socket.IO adapter and pub/sub| Cache
  Paystack -->|Signed webhook| API
  Flutterwave -->|Verified webhook| API
```

The API owns validation, pricing, authorization, order transitions, and payment confirmation. PostgreSQL is the source of truth. Redis distributes Socket.IO events between API instances; it is not the order database. The browser never determines an order's final price or payment state.

### Request and Event Flow

1. A customer selects a vendor and services in the PWA.
2. The API validates the request, reads prices from that vendor's catalog, and creates the order and item rows in one database transaction.
3. The customer chooses Paystack or Flutterwave and is redirected to the selected provider. A browser redirect alone does not mark the order paid.
4. Signed provider webhooks and server-side callback verification are checked against the provider and reconciled with the exact reference, amount, and NGN currency before payment/order state changes transactionally.
5. The vendor receives a real-time paid-order event and has two minutes to accept. An API worker expires overdue, unaccepted paid orders and flags them for operations reconciliation.
6. A courier claims an eligible dispatch. The same courier handles pickup and return; authenticated status and location events are sent to authorized order subscribers.
7. The courier completes delivery only after validating the customer's six-digit code.

## Order Lifecycle

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> DRIVER_ASSIGNED_FOR_PICKUP: paid, vendor accepted, courier claims
  DRIVER_ASSIGNED_FOR_PICKUP --> PICKED_UP: courier confirms pickup
  PICKED_UP --> AT_LAUNDROMAT: courier confirms handoff
  AT_LAUNDROMAT --> PROCESSING: vendor starts care
  PROCESSING --> READY_FOR_DELIVERY: vendor marks ready
  READY_FOR_DELIVERY --> DRIVER_ASSIGNED_FOR_DROPOFF: assigned courier starts return
  DRIVER_ASSIGNED_FOR_DROPOFF --> DELIVERED: valid customer OTP
  CREATED --> CANCELLED: customer/admin before pickup
  DRIVER_ASSIGNED_FOR_PICKUP --> CANCELLED: customer/admin before pickup
  DELIVERED --> [*]
  CANCELLED --> [*]
```

State transitions are checked in application code and performed under `SELECT ... FOR UPDATE`, preventing concurrent requests from advancing the same order twice. Paid-order cancellation is rejected until operations completes a refund. The acceptance deadline starts when payment is confirmed, not when an unpaid order is first created.

## Technology and Repository Layout

| Area | Implementation |
| --- | --- |
| Web | Next.js 16 App Router, React 19, TypeScript, Tailwind CSS, Lucide icons |
| API | Node.js, Express 4, TypeScript, Zod; dev and Docker images pin Node.js 24.23.0 |
| Real time | Socket.IO with Redis adapter |
| Persistence | PostgreSQL 16, PostGIS, parameterized SQL, `pg` connection pool |
| Authentication | bcrypt password hashing and signed JWTs |
| Local infrastructure | Docker Compose, PostGIS and Redis health checks |
| Development environment | GitHub Codespaces dev container using Docker Compose services |

```text
.
├── .devcontainer/
│   └── devcontainer.json
├── backend/
│   ├── db/                 # Initial schema and pilot seed data
│   └── src/                # Auth, API, orders, lifecycle, provisioning CLI
├── frontend/
│   ├── app/                # Customer, vendor, courier, and isolated operations routes
│   └── public/             # Manifest, icons, service worker
├── docker-compose.yml      # Development and production profiles
├── package.json            # npm workspace scripts
└── README.md
```

## Quick Start

### GitHub Codespaces

Open the repository in a Codespace using the configured dev container. It starts PostgreSQL/PostGIS and Redis, installs the lockfile-pinned dependencies in `updateContentCommand`, and applies migrations once in `postCreateCommand`. On each start, a short toolchain and service-readiness check runs. Start the app when needed with `npm run dev`; its development JWT and OTP keys are generated randomly for that process and are never written to disk.

For local Docker Compose development:

```sh
cp .env.example .env
docker compose --profile development up --build
npm run migrate:dev -w @laundry-map/backend
npm run dev
```

Open the forwarded **3000** port for the PWA. The API listens on **4000**. PostgreSQL and Redis are available on **127.0.0.1:5432** and **127.0.0.1:6379** for host-based local tools; Codespaces does not forward these internal service ports. The development database uses trust authentication only on the private Compose network with host access bound to loopback. Never use this development profile for production.

### Host-Based Development

Requirements: Node.js **24.23.0** (see `.nvmrc`), npm **11.21.3**, and Docker Compose v2.

```sh
docker compose --profile development up -d postgres redis
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
npm ci
npm run dev
```

The backend loads `backend/.env`; Next.js loads `frontend/.env.local`. `npm run dev` supplies process-local random JWT and OTP keys; they are not persisted, and existing externally supplied values are validated rather than replaced. A direct backend launch must provide valid `JWT_SECRET` and `OTP_ENCRYPTION_KEY` values. Apply pending schema changes with `npm run migrate:dev -w @laundry-map/backend` after the database is available. To stop the data services, run `docker compose --profile development down`. The named database volume persists across restarts. The development-only PostgreSQL service explicitly enables the sample vendor SQL seed on first initialization; production deployments do not apply it.

To create local test accounts after migrations, set `SEED_PASSWORD` in `backend/.env` (minimum 12 characters) and run `npm run seed -w @laundry-map/backend`. The script is disabled in production and idempotently creates `customer@laundry-map.test`, `vendor@laundry-map.test`, `courier@laundry-map.test`, and `admin@laundry-map.test` using that local password.

> `docker compose down -v` deletes the persistent database and Redis volumes. Use it only when you intentionally want to erase local data and reload the seed.

### Workspace Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Run API and web development servers concurrently |
| `npm run typecheck` | Typecheck both workspaces |
| `npm run lint` | Run the repository ESLint rules |
| `npm test` | Run backend, frontend, API, payment verification, and service-worker tests |
| `NEXT_PUBLIC_API_URL=https://api.example.com npm run build` | Lint, typecheck, and build backend and Next.js frontend |
| `npm run dev:check` | Verify pinned Node/npm versions and Compose service readiness |
| `npm run migrate:dev -w @laundry-map/backend` | Apply tracked schema migrations from a development shell |
| `npm run provision:partner -w @laundry-map/backend` | Create a vendor or courier account |

## Configuration

Compose reads the root `.env`. For direct host development, use the backend and frontend env examples in their respective workspaces. `.env*`, local credentials, private keys, logs, caches, and runtime database files are ignored by Git and excluded from Docker build contexts.

| Variable | Used by | Description |
| --- | --- | --- |
| `JWT_SECRET` | API | At least 32 characters; provide through an environment secret store for deployed environments. The local `npm run dev` launcher generates a process-local development value. |
| `OTP_ENCRYPTION_KEY` | API | Independent key material of at least 32 UTF-8 bytes for AES-GCM delivery-code encryption. Supply it through an environment secret store in deployed environments; the local launcher generates a process-local value. Rotating `JWT_SECRET` does not invalidate active delivery codes. |
| `JWT_EXPIRES_IN` | API | JWT lifetime; defaults to `12h`. |
| `WEB_ORIGIN` | API | Comma-separated valid browser origins; HTTPS is mandatory in production. |
| `CORS_ORIGIN` | API | Additional comma-separated browser origins; HTTPS is mandatory in production. `https://laundry-map-alpha.vercel.app` is explicitly allowed alongside configured origins. |
| `ALLOWED_ORIGINS` | API | Comma-separated CORS allowlist. HTTPS Vercel preview subdomains, the deployed Laundry Map frontend, and localhost development are included by default. |
| `DATABASE_URL` | API | PostgreSQL connection string; Supabase direct and pooler URLs are supported. Production value must be supplied by the deployment secret store. |
| `DATABASE_SSL` | API | Must be `true` in production; Supabase PostgreSQL connections use TLS with pooler-compatible certificate handling. |
| Supabase service-role key | API | Not required: PostgreSQL persistence uses `pg` and `DATABASE_URL` directly. |
| `REDIS_URL` | API | Development Redis is isolated to the local Compose network; production must use authenticated `rediss://`. |
| `NEXT_PUBLIC_API_URL` | Web and API | Required public API URL; HTTPS is mandatory in production and it is embedded at web build time. |
| `NEXT_PUBLIC_SOCKET_URL` | Web | Optional Socket.IO origin; defaults to `NEXT_PUBLIC_API_URL`. |
| `PAYSTACK_SECRET_KEY` | API | Environment-store secret for Paystack initialization and HMAC-SHA512 webhook verification. |
| `PAYSTACK_WEBHOOK_SECRET` | API | Optional separate Paystack webhook secret; falls back to `PAYSTACK_SECRET_KEY`. |
| `NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY` | Web | Safe Paystack public/test key embedded in the frontend when popup checkout is used. |
| `COURIER_FEE_KOBO` | API | Positive safe integer kobo flat courier leg fee included in each order total. Required in production; development defaults to `150000` (₦1,500). |
| `COURIER_DIRECT_SPLIT_ENABLED` | API | Set `true` to allow verified courier Paystack subaccounts and direct split routing. |
| `FLUTTERWAVE_SECRET_KEY` | API | Environment-store secret for Flutterwave checkout initialization. |
| `FLUTTERWAVE_SECRET_HASH` | API | Environment-store secret used to verify Flutterwave webhook HMAC signatures over the raw body. |
| `TRUST_PROXY` | API | Trusted proxy hop count or address list; production must set this to match the ingress topology. |
| `SOCKET_IO_TRANSPORTS` | API | Comma-separated `websocket` and/or `polling`; production polling requires sticky sessions at the load balancer. |

Do not commit `.env` files, production keys, credentials, or customer data. The runtime rejects example/placeholder values for required signing and encryption keys. Set Codespaces Secrets only for optional provider sandbox integrations; use separate production secrets in the deployment platform and never copy production credentials into a Codespace.

### Codespaces Prebuilds and Lifecycle

Configure prebuilds in the repository's **Settings → Codespaces → Prebuilds** (prebuild configuration is a GitHub repository setting, not a workflow file):

1. Create a prebuild for the primary branch (`main`) and any actively used integration branch.
2. Use the default dev container configuration and enable rebuilds on pushes; add pull-request prebuilds only for branches where faster onboarding justifies their extra build minutes.
3. Keep the prebuild region aligned with the team and review prebuild minutes/storage usage regularly. `npm ci` runs in the prebuild lifecycle, so dependency installation is cached into the ready-to-use workspace image.

For cost control, set the organization/repository idle timeout to **30 minutes** and delete abandoned Codespaces after **14 days** (or the stricter team policy). Stop a workspace when stepping away, delete unused workspaces rather than merely stopping them, and remove persistent database volumes when their data is no longer needed. Prebuild branches and cadence should match active work; each additional branch and rebuild consumes Actions/storage quota.

Codespaces Secrets are available under **Settings → Secrets and variables → Codespaces** at repository, organization, or user scope. Add only sandbox integration values needed by the Codespace (for example `PAYSTACK_SECRET_KEY` or `FLUTTERWAVE_SECRET_KEY`); do not store deploy credentials there. Runtime JWT/OTP development values are generated per `npm run dev` process and do not require a Codespaces Secret.

## Personas and Workflows

### Customer

- Use one-tap Karu, Mararaba, Nyanya, Nasarawa, and Abuja map presets or opt in to share the device location for a nearby-vendor search.
- Browse live partner pins, distances, and Wash & Fold, Dry Cleaning, and Ironing prices.
- Select Wash & Fold, Dry Cleaning, or Ironing.
- Enter pickup and delivery addresses; location coordinates are requested only after tapping **Use my location**. The server calculates the authoritative order total.
- Pay through Paystack or Flutterwave and follow the live eight-stage order timeline, server-calculated care/delivery/total price breakdown, courier location, and prominent six-digit delivery code. Redirect parameters trigger server-side provider verification; only verified provider responses and webhooks can update payment state.

### Vendor

- Register with business name/address and a Karu, Mararaba, Nyanya, Nasarawa, or Abuja service zone, then wait for operations approval.
- Receive real-time paid-order alerts with a visual/chime notification and server-issued two-minute countdown.
- Accept the order, move it through processing, and mark it ready for delivery.
- Inspect the vendor's current catalog prices in the vendor workspace.

### Courier

- Register with vehicle type and a Karu, Mararaba, Nyanya, Nasarawa, or Abuja service zone, then wait for operations verification.
- Receive real-time dispatch availability and claim paid, vendor-accepted jobs; assignments are atomic and first-come.
- Navigate both legs: customer pickup to laundromat handoff, then laundromat pickup to customer drop-off.
- Optionally share live location; confirm final delivery with the customer's six-digit code.

### Operations Admin

- Sign in at `/ops-admin/login`; successful authentication opens `/portal/admin`. `/admin` and `/ops-admin` redirect to the protected portal.
- The portal verifies its saved JWT against the admin overview endpoint before rendering controls. The API independently checks `ADMIN` role authorization on every admin and operations request.
- Search and activate/suspend accounts; manage vendor approval, operating hours, and NGN catalog prices; manage courier verification and availability; inspect metrics, orders, refunds, and platform settings.
- The frontpage links to all four portals. The admin portal sets `noindex, nofollow`; production portal requests require the shared `.laundrymap.ng` session cookie at the proxy, and the portal verifies role against the API before rendering controls. Preview and local hosts use the same server-verified client guard.

## API Reference

All routes are served from the API origin. Routes marked **JWT** require `Authorization: Bearer <token>`.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /health/live` | Public | Process liveness |
| `GET /health` | Public | Canonical Render health response: `{"status":"ok"}` |
| `GET /health/ready` | Public | PostgreSQL and Redis readiness |
| `POST /api/auth/register` | Public | Register a customer, vendor (`role`, business details, and corridor coordinates), or courier (`role`, vehicle type, and service zone); returns a signed JWT and profile. Partner JWTs are marked pending and cannot access protected APIs before approval. |
| `POST /api/auth/login` | Public | Authenticate a customer, vendor, courier, or administrator; the operations UI accepts only `ADMIN` accounts |
| `GET /api/vendors?latitude=...&longitude=...` | Public | Find nearby active vendors and services |
| `GET /api/pricing` | Public | Read the configured NGN pickup/delivery fee |
| `POST /api/orders` | Customer JWT | Create order with server-side catalog pricing |
| `GET /api/orders` | Customer JWT | List customer's orders and timeline |
| `GET /api/orders/:id` | Participant JWT | Read an order visible to the caller |
| `PATCH /api/orders/:id/status` | Participant JWT | Request a role-authorized lifecycle transition; customer cancellation is limited to before pickup |
| `POST /api/payments/initialize` | Customer JWT | Initialize Paystack or Flutterwave checkout with `{ "orderId": "...", "provider": "PAYSTACK" }` or `FLUTTERWAVE` |
| `GET /api/payments/verify/:reference` | Customer JWT | Server-verify a Paystack charge by reference or a Flutterwave transaction with `?transaction_id=...`, then reconcile exact amount and NGN currency |
| `POST /api/payments/paystack/webhook` | Paystack signature | Verify and confirm a Paystack payment |
| `POST /api/payments/flutterwave/webhook` | Flutterwave hash | Verify and confirm a Flutterwave payment |
| `POST /api/operations/orders/:id/refund` | Admin JWT | Record a provider refund already completed by operations; accepts `refundReference` and `reason`, updates lifecycle state transactionally, and writes an audit event |
| `GET /api/admin/overview` | Admin JWT | Operations metrics for order states, payment volume, vendors, couriers, and refunds |
| `GET/PATCH /api/admin/users`, `/api/admin/users/:id/status` | Admin JWT | Search accounts and activate or suspend them |
| `GET/PATCH /api/admin/vendors`, `/api/admin/vendors/:id/status` | Admin JWT | Approve or suspend vendors and manage operating controls |
| `GET/PATCH /api/admin/couriers`, `/api/admin/couriers/:id/status` | Admin JWT | Verify or suspend couriers and inspect availability |
| `GET /api/admin/orders`, `/api/admin/refunds` | Admin JWT | Inspect order histories, reconciliation cases, and confirmed refunds |
| `GET /api/admin/payments`, `GET/PATCH /api/admin/disputes` | Admin JWT | Inspect webhook/reconciliation logs and resolve customer disputes |
| `POST /api/admin/orders/:id/assign` | Admin JWT | Manually assign an eligible paid order to a courier account |
| `GET/PUT /api/admin/settings`, `/api/admin/settings/:key` | Admin JWT | Manage platform settings and the Karu-Mararaba corridor |
| `PUT /api/admin/pricing/:vendorId/:service` | Admin JWT | Update vendor catalog pricing in whole NGN; the API converts and stores integer kobo |
| `GET /api/vendor/orders` | Vendor JWT | List paid vendor orders |
| `GET /api/vendor/catalog` | Vendor JWT | Inspect the signed-in vendor's catalog and integer-kobo prices |
| `PUT/DELETE /api/vendor/catalog/:service`, `PATCH /api/vendor/status` | Vendor JWT | Edit NGN rates and set storefront capacity |
| `GET /api/vendor/balance` | Vendor JWT | Read payout/escrow totals and ledger entries |
| `POST /api/vendor/orders/:id/accept` | Vendor JWT | Accept within the response window |
| `GET /api/courier/jobs` | Courier JWT | List eligible and assigned jobs |
| `POST /api/courier/jobs/:id/accept` | Courier JWT | Claim an available dispatch |
| `POST /api/courier/jobs/:id/complete` | Assigned courier JWT | Verify OTP and complete delivery |
| `GET/PATCH /api/courier/status`, `POST /api/courier/location` | Courier JWT | Toggle availability and persist live presence coordinates |
| `GET /api/courier/balance` | Courier JWT | Read earnings, pending escrow, and ledger entries |

Order creation accepts `vendorId`, pickup/delivery addresses and coordinates, and `items` containing a `service` and integer `quantity`. Any client-supplied price is not used. Values are validated at the API boundary.

## Real-Time Events

Socket.IO connects to the API origin with the JWT in the handshake auth payload:

```ts
io(API_URL, { auth: { token } });
```

| Direction | Event | Payload / behavior |
| --- | --- | --- |
| Client to server | `order:subscribe` | Order ID; joins only if the caller is an authorized participant |
| Client to server | `driver:location` | `{ orderId, latitude, longitude }`; courier-only, validated and persisted as the latest point |
| Client to server | `health:ping` | Acknowledges an authenticated WebSocket round trip with a server timestamp |
| Server to client | `order:created` | Newly paid order available to its customer or vendor |
| Server to client | `order:status` | Status or payment-state update for authorized order participants |
| Server to client | `vendor:accepted` | Vendor acceptance event for the order room |
| Server to client | `dispatch:available` | Signals courier clients to refresh eligible jobs |
| Server to client | `driver:location` | Latest courier coordinates for subscribed order clients |

The Redis adapter allows Socket.IO events to cross API instances. Production configures an HTTP-only secure affinity cookie and honors forwarded headers only from the `TRUST_PROXY` addresses/hops. The ingress must forward `X-Forwarded-Proto` and WebSocket upgrade headers. If polling is enabled behind a multi-instance load balancer, configure cookie-based sticky sessions; alternatively set `SOCKET_IO_TRANSPORTS=websocket` where clients and ingress support it.

## Data and Performance

```mermaid
erDiagram
  USERS ||--o{ ORDERS : places
  USERS ||--o{ ORDERS : fulfills
  USERS ||--o| VENDORS : operates
  VENDORS ||--o{ ORDERS : receives
  VENDORS ||--o{ VENDOR_SERVICE_PRICES : offers
  ORDERS ||--|{ ORDER_ITEMS : contains
  ORDERS ||--o{ ORDER_STATUS_HISTORY : records
  ORDERS ||--o{ PAYMENTS : has
  ORDERS ||--o{ COURIER_LOCATIONS : tracks
```

- Monetary values are stored as integer kobo; API catalog prices are loaded from `vendor_service_prices` and totals are calculated server-side.
- Vendor locations and order addresses use PostGIS `GEOGRAPHY(POINT, 4326)`. A GIST index supports nearby vendor lookup.
- Orders, order items, history, payment confirmation, and courier assignment use PostgreSQL transactions where consistency matters.
- Common customer, vendor, courier, payment, and history access paths have dedicated indexes. Vendor search returns at most 30 results; order queues are capped at 100.
- The PostgreSQL pool is capped at 20 connections per API instance. Account for the aggregate pool size when scaling instances against a managed database's connection limit.
- Courier location sharing upserts one latest point per courier/order pair and removes it when delivery completes; the application does not retain a growing breadcrumb trail.
- Redis is used for Socket.IO fan-out. PostgreSQL remains authoritative for orders, payments, vendor catalog, and order history.

These are implementation choices, not benchmark claims. Measure query plans, pool saturation, event latency, and API response times with pilot traffic before setting performance targets.

## Security and Payments

- Passwords are hashed with bcrypt; request bodies and coordinates are validated with Zod.
- JWT authentication and role checks protect REST routes and Socket.IO subscriptions. Every `/api/admin/*` and `/api/operations/*` route requires `ADMIN`; order-room membership is checked against the database.
- Helmet, CORS allowlisting, and API rate limiting are enabled.
- Paystack signatures use HMAC-SHA512 and Flutterwave signatures use HMAC-SHA256; both use constant-time comparison against the exact raw body. Legacy shared-hash-only Flutterwave headers are rejected.
- Webhook event IDs are persisted with payload hashes to make retries idempotent. Confirmations require a matching initialized provider reference, exact amount, and NGN currency. Payment, order, and webhook event updates share a database transaction.
- Invalid amounts/currencies, unknown references, late payment events, and cancellation races are written to reconciliation logs; they never mark a cancelled order paid.
- Delivery codes are generated with a cryptographically secure random source. The database stores a bcrypt verification hash and a separately AES-GCM-encrypted copy so the customer can retrieve the code after signing in. AES-GCM uses the dedicated `OTP_ENCRYPTION_KEY`, independently of JWT signing keys.
- Paid orders not accepted within two minutes are cancelled under row locks and marked for payment reconciliation. The worker logs the successful payment reference and emits `order:status` to the order participants.
- Refund confirmation is restricted to `ADMIN`. An operator must first complete the refund with the provider; the route records the external refund reference, closes the reconciliation requirement, marks the order/payment refunded, and emits the resulting order status. It does not call either provider's refund API.
- Paystack subaccounts are configured through `/api/bank/resolve` and `/api/subaccount`. A verified vendor subaccount receives the flat or subaccount split in transaction initialization; unverified vendors fall back to platform-held settlement. Courier direct splits are disabled unless `COURIER_DIRECT_SPLIT_ENABLED=true`.
- Every order is split with integer kobo: total = subtotal + delivery fee, and subtotal = platform commission + vendor net. The internal split is exposed as `subtotalKobo`, `deliveryFeeKobo`, `platformFeeKobo`, `vendorNetKobo`, and `courierFeeKobo`.
- `ledger_entries` is append-only and double-entry journaled. Successful settlement creates escrow/platform entries, delivery creates balanced escrow-to-vendor/courier/platform earning entries, gateway fees are reconciled from webhook payloads, and confirmed refunds create refund-liability reversals. No ledger update can be issued outside a database transaction.
- API requests are never cached by the service worker. Navigations use a network-first strategy with the cached root shell as the offline fallback; only the shell and versioned Next.js static assets enter the runtime cache. Courier coordinates require an explicit user action and are available only to authorized order participants.

Never treat the frontend redirect, a client event, or a provider response shown in the browser as proof of payment. Configure provider webhooks to reach the deployed API over HTTPS.

## Testing and Quality

```sh
npm ci
npm run typecheck
npm test
npm run test:coverage
NEXT_PUBLIC_API_URL=https://api.laundrymap.ng npm run build
```

### Integration Test Setup

The database-backed tests cover migration records and PostGIS geography queries, transactional order creation, courier assignment locking, OTP verification after JWT-key rotation, timeout/refund reconciliation, webhook idempotency and mismatch/late-payment logging, authenticated order rooms, and Redis adapter fan-out. They are skipped by default when local services are absent. Start PostgreSQL/PostGIS and Redis, apply migrations, then enable the integration suites:

```sh
docker compose --profile development up -d postgres redis
npm run migrate:dev -w @laundry-map/backend
RUN_INTEGRATION_TESTS=true npm test
RUN_INTEGRATION_TESTS=true npm run test:coverage
```

Run the dedicated multi-role lifecycle/API suite with `npm run test:lifecycle`. It requires PostgreSQL/PostGIS and Redis. In CI, migrations, PostgreSQL/PostGIS, Redis, lifecycle tests, unit tests, coverage, and production builds run automatically.

`.github/workflows/ci.yml` runs migrations and those integration tests against PostgreSQL/PostGIS and Redis service containers, then typechecks, measures coverage, and builds with `NEXT_PUBLIC_API_URL=https://api.laundrymap.ng`.

## System Test Scores & Quality Metrics

**Verification timestamp:** `2026-11-29` · **Runtime:** Node.js 24.22.3 · **Environment:** Local Codespace with PostgreSQL 18.7, PostGIS 3.6.1, and Redis 8.4.2. All opt-in database-backed suites ran against these live services. The repository's Compose configuration specifies PostgreSQL 16/PostGIS 3.4 and Redis 7, so this run does not replace version-matched staging verification. The project requires Node.js 22.13 or later; developer containers and Docker images pin Node.js 24.23.0, while deployment uses Node.js 22.

| Area | Result | Verification |
| --- | --- | --- |
| Type safety | **Pass** | `npm run typecheck`; backend and frontend |
| Unit/API/frontend and database integration tests | **46 passed, 0 skipped** | `RUN_INTEGRATION_TESTS=true npm test`; 37 backend and 9 frontend tests, including 6 PostGIS/Redis integration cases and 2 lifecycle cases. |
| Dedicated lifecycle suite | **2 passed** | `npm run test:lifecycle`; PostgreSQL/PostGIS and Redis were available. |
| Instrumented coverage | **64.83% lines / 62.87% branches / 63.95% functions** | `RUN_INTEGRATION_TESTS=true npm run test:coverage`; 46 passed, 0 skipped |
| Production build | **Pass** | `NEXT_PUBLIC_API_URL=https://api.laundrymap.ng npm run build`; backend TypeScript and Next.js 16 production build |
| PostgreSQL/PostGIS migrations and integration cases | **Pass** | All 6 tracked migrations applied and verified on PostgreSQL 18.7/PostGIS 3.6.1; see version-match caveat above |
| Redis adapter integration | **Pass** | Authenticated order-room authorization and Redis adapter fan-out exercised against local Redis 8.4.2 |
| GitHub Actions | **Configured** | `.github/workflows/ci.yml`; workflow status was not queried during this local verification |
| Lighthouse and production performance | **Not measured** | No browser/Lighthouse run or representative production load test |

The test framework is Node's built-in `node:test` with `tsx`; Jest and PyTest are not configured in this repository. Coverage includes the database-backed integration suites. Do not treat localhost latency measurements as service-level objectives.

**Launch status:** Build, typecheck, and live database-backed tests pass in this Codespace, but production launch is not yet verified. Before handling live orders, run the suite against the deployment's PostgreSQL 16/PostGIS and Redis 7-compatible managed services and complete the staging, provider sandbox, backup/restore, proxy, and independent security checks below.

## Partner Provisioning

Public role-aware sign-up creates vendor and courier applications in PostgreSQL transactionally, including PostGIS vendor coordinates and courier vehicle/service-zone fields. New partner accounts require operations approval before protected workspace API access. Operations can also provision accounts from a securely configured shell:

```sh
npm run provision:partner -w @laundry-map/backend
```

Required environment variables:

| Variable | Requirement |
| --- | --- |
| `PARTNER_ROLE` | `VENDOR` or `COURIER` |
| `FULL_NAME` | 2-120 characters |
| `EMAIL` | Valid email; normalized to lowercase |
| `PHONE` | Nigerian international format: `+234` plus 10 digits |
| `PASSWORD` | 12-72 characters; provide through a secret manager or secure prompt |

For `VENDOR`, also provide `BUSINESS_NAME`, `BUSINESS_ADDRESS`, `LATITUDE`, `LONGITUDE`, and explicit `WASH_AND_FOLD_PRICE_NAIRA`, `DRY_CLEANING_PRICE_NAIRA`, and `IRONING_PRICE_NAIRA` values. Vendor pricing has no pilot/default fallback. The command hashes passwords and creates the user, vendor, and catalog rows transactionally.

The seeded `.example` vendor accounts populate the local directory only; they are not operational login accounts. Do not put partner passwords in committed files or shell history.

## Production Deployment (Vercel + Render + Custom Domains)

### DNS

- Create the apex `A`/`AAAA` records shown by Vercel for `laundrymap.ng`, or use Vercel's recommended DNS configuration.
- Create a `CNAME` record for `www` pointing to Vercel's assigned hostname.
- Create a `CNAME` record for `api` pointing to the hostname assigned to the Render web service.
- Add and verify both custom domains in Vercel and the `api` domain in Render. HTTPS certificates and redirects are managed by those platforms.

### Vercel frontend

Import the repository, set **Root Directory** to `frontend`, and deploy with the checked-in `frontend/vercel.json`. Configure:

- `NEXT_PUBLIC_API_URL=https://api.laundrymap.ng`

The API origin is used for both REST and authenticated Socket.IO connections. This public value is a build-time variable; redeploy the frontend after changing it.

### Render backend

Use the root `render.yaml` Blueprint. Render creates the Node 22 web service in Frankfurt with the `/health` health check, migration pre-deploy command, and starter plan. Set these secret values in the Render environment group or service:

- `DATABASE_URL` (managed PostgreSQL/Neon-style TLS connection string)
- `DATABASE_SSL=true`
- `REDIS_URL` (authenticated `rediss://` connection)
- `JWT_SECRET`
- `OTP_ENCRYPTION_KEY`
- `PAYSTACK_SECRET_KEY`
- `FLUTTERWAVE_SECRET_KEY`
- `FLUTTERWAVE_SECRET_HASH`

Keep `CORS_ORIGIN=https://laundrymap.ng,https://www.laundrymap.ng`, `WEB_ORIGIN=https://laundrymap.ng,https://www.laundrymap.ng`, `NEXT_PUBLIC_API_URL=https://api.laundrymap.ng`, `TRUST_PROXY=1`, `SOCKET_IO_TRANSPORTS=websocket,polling`, `NODE_ENV=production`, and `PORT=10000`.

### Managed database

Provision PostgreSQL 16 with PostGIS and create it as a database superuser or with privileges equivalent to creating extensions. Run this once before the migration:

```sql
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```

The Render pre-deploy command applies the tracked migrations with the advisory-lock migration runner. The application container and migration runner must use the same `DATABASE_URL`.

## Production Readiness

Implemented production controls:

- Runtime validation requires a 32-character `JWT_SECRET`, valid `WEB_ORIGIN`, and an HTTPS `NEXT_PUBLIC_API_URL` in production. Production database connections require `DATABASE_SSL=true`; Redis requires authenticated `rediss://`.
- PostgreSQL pool size is capped at five connections per API instance. Migration advisory locks are transaction-scoped, so serialized schema updates work through transaction-mode Supabase poolers.
- Runtime validation requires separate `OTP_ENCRYPTION_KEY` material (at least 32 UTF-8 bytes); AES-GCM delivery codes no longer depend on `JWT_SECRET`.
- Runtime validation requires an explicit positive `COURIER_FEE_KOBO` in production; the pricing endpoint and order creation use the same validated value.
- The production Compose profile rejects missing externally managed database/cache URLs and payment/JWT/OTP-encryption keys; it has no development credential fallback and does not start local database services.
- `npm run migrate -w @laundry-map/backend` uses transaction-scoped PostgreSQL advisory locks, records filenames and SHA-256 checksums in `laundry_map_schema_migrations`, applies migrations transactionally, and rejects edits to already-applied migrations. Transaction-scoped locks support Supabase transaction poolers. Existing databases with the original schema are baselined at `001_init.sql`; new databases apply it before later migrations. The backend start command also checks/applies pending migrations before serving requests.
- Migration `006_courier_service_zone.sql` adds the corridor service-zone field used by courier registration.
- Migration `008_portal_features.sql` adds the expanded laundry service types, storefront capacity, courier presence, seed-order idempotency, and dispute tracking without modifying earlier migrations.
- Migration `009_schema_safety.sql` verifies PostGIS/pgcrypto availability and repairs the payment status check and vendor acceptance deadline index idempotently.
- Payment webhook event IDs and payload hashes are stored transactionally. Reconciliation-required payments and cancellation races are recorded for operational follow-up.
- Unaccepted paid orders are expired by a periodic worker, using row locks and reconciliation logging. The admin-only refund route records confirmation of a refund performed through the payment provider; provider refund execution is not automated.
- CI provisions PostgreSQL/PostGIS and Redis, runs migrations and database-backed integration tests, and checks type safety, test coverage, and the production build.
- Socket.IO supports Redis fan-out, a secure affinity cookie for production polling, origin validation, and explicit trusted-proxy configuration.
- The service worker avoids API and arbitrary page caching and uses the installed app shell for offline navigations.

Before a public launch, deploy against managed PostgreSQL/PostGIS and Redis, validate the migration and rollback process, test both payment providers' signatures/retries in their sandboxes, and verify proxy affinity and forwarded headers. Add provider API refund execution, structured metrics/tracing/alerting, backup restore drills, privacy and retention policies, customer support procedures, and a review of Nigerian legal/regulatory requirements. Complete independent security review and load testing; this repository does not publish an SLA or production benchmark.

The Compose `production` profile is an application container deployment template, not a managed-services or secret-store provisioner. Inject required values from the deployment platform's secret store and set the trusted proxy topology explicitly.

## Current Boundaries

- Paystack and Flutterwave checkout initialization and webhook verification are implemented. Provider sandbox settlement and database-backed delivery/retry behavior still require staging verification.
- Provider refund execution is not implemented. Operations must refund through the provider dashboard or another approved process before using the admin-only confirmation route. Customers can cancel only before pickup; paid cancellation is rejected and creates a reconciliation record for operations.
- There is no automatic courier dispatch algorithm, geocoding provider, address autocomplete, or configured live turnaround estimate. The address preview accepts a service zone and text address; coordinates are still chosen from browser GPS or the selected corridor center.
- Render's pre-deploy step and backend startup both run the idempotent schema installer: `npm run migrate -w @laundry-map/backend`. It applies the tracked PostGIS schema and migrations; do not run `002_seed.sql` or the sample-account seed against production. The SQL sample seed requires the explicit `laundry_map.allow_sample_seed=on` setting, and the sample-account script rejects `NODE_ENV=production`. Real vendors and prices must be registered through onboarding/admin workflows.
- Database-backed tests cover migration, PostGIS, transactional order, webhook reconciliation, OTP, refund, Socket.IO authorization, and Redis fan-out; they run when PostgreSQL/PostGIS and Redis are available and are otherwise skipped. Provider sandbox, browser end-to-end, and external refund-provider tests are not included.

See [LICENSE](LICENSE) for license terms.