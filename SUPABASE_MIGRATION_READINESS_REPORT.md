# RMS — Supabase PostgreSQL Migration Readiness Audit

- **Target System:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Audit Scope:** Phases 1–8 completed; Phase 9 has not started (Read-Only Audit)
- **Target Supabase Development Project ID:** `jaaekqbtaogejedyzyje`
- **Audit Date:** 2026-12-07

> [!NOTE]
> **MCP & Live Environment Status:** No Supabase MCP server was connected in this session (`list_resources` / MCP catalog only exposed `dak_dak-data-agent-kit` and `dak_dak-notebook`). All codebase findings below are **VERIFIED FACTS** inspected directly from the local repository and runtime artifacts; live Supabase project settings for `jaaekqbtaogejedyzyje` are marked as **UNVERIFIED ASSUMPTIONS** requiring later verification.

---

## 1. Existing Architecture Findings (VERIFIED FACTS)

### 1.1 Runtime & Monorepo Topology
- **Runtime:** Node.js `v24.19.0`, TypeScript `^5.8.2` across three npm workspaces (`shared`, `server`, `client`).
- **Backend Server:** Express `^4.21.2` + Socket.IO `^4.8.1` (`server/src/app.ts`, `server/src/index.ts`).
- **Database Engine:** Built-in synchronous `node:sqlite` (`DatabaseSync`) configured in `server/src/db/connection.ts` with:
  - `PRAGMA journal_mode = WAL;` (for file-backed DBs)
  - `PRAGMA foreign_keys = ON;`
  - `PRAGMA busy_timeout = 5000;`
- **Local Runtime Data:** `server/data/restaurant.db` (`4,096` bytes) currently sits alongside `restaurant.db-shm` (`32,768` bytes) and an active `restaurant.db-wal` (`844,632` bytes), meaning live data resides in the WAL file until checkpointed.
- **File Uploads:** Local disk storage via `multer` memory storage + magic-byte validation (`png`, `jpg`, `webp`) in `server/src/security/upload.ts`:
  - Public assets (`/uploads/logos|categories|menu|payment_qr`) served via `express.static`.
  - Private payment evidence stored outside `/uploads` in `../private_evidence` and served only through authenticated RBAC/customer-session checks at `/api/evidence/:filename` (`server/src/routes/billing.routes.ts`).

### 1.2 Schema & Migrations Inventory (31 Tables Across 8 Migrations)
Migrations run sequentially inside `BEGIN IMMEDIATE ... COMMIT` via `server/src/db/migrator.ts`, tracked in `schema_migrations(id, applied_at)`:
1. `001_initial_schema`: `schema_migrations`, `roles`, `role_permissions`, `staff`, `staff_sessions`, `restaurant_settings`, `restaurant_tables`, `table_qr_tokens`, `table_merges`, `food_categories`, `menu_items`, `menu_item_sizes`, `menu_item_addons`, `customer_sessions`, `orders`, `order_items`, `chef_assignments`, `order_requests`, `order_activity_logs`, `bills`, `bill_orders`, `discounts`, `payment_configs`, `payments`, `payment_verifications`, `receipts`, `reservations`, `ingredients`, `inventory_movements`, `customer_reviews`, `menu_item_ratings`, `notifications`, `audit_logs`, `offline_sync_records`.
2. `002_menu_enhancements`: Category `image_url`; menu item `prep_time_minutes`, `spice_enabled`, `allowed_spice_levels`; addon `group_name_en`, `group_name_ne`.
3. `003_order_operations`: Order attribution columns (`served_by_staff_id`, `rejected_by_staff_id`, `rejected_at`).
4. `004_billing_enhancements`: `discounts.valid_until`; indexes on `bill_orders(order_id)` and `bills(table_id, status)`.
5. `005_audit_integrity`: `payments.submitted_by_customer_session_id` + index.
6. `006_reservations_feedback`: Settings (`reservation_default_duration_minutes`, `reservation_slot_buffer_minutes`); reservation columns (`client_mutation_id`, `public_access_token_hash`, `duration_minutes`, `checked_in_at`, `checked_in_by_staff_id`, `cancellation_reason`, `version`) + unique indexes; new tables `reservation_status_history`, `reservation_table_assignments`; review moderation (`status`, `updated_at`) + unique `(review_id, menu_item_id)`.
7. `007_phase7_systems`: Inventory `notes`, `updated_by_staff_id`, `movement_type`, `client_mutation_id` (partial unique index); `low_stock_alerts` (partial unique `WHERE status = 'ACTIVE'`); notification `entity_type`, `entity_id`, `dedup_key` (partial unique), `read_at`; `order_requests` extensions + partial unique `WHERE status = 'PENDING'`; new tables `order_request_history`, `financial_adjustments`.
8. `008_phase8_offline_sync`: `restaurant_settings.menu_version`; `offline_sync_records` extensions (`http_status`, `response_json`, `actor_key`, `resolved_at`, `resolved_by_staff_id`, `resolution_choice`, `updated_at`) + indexes.

### 1.3 Domain Architecture Findings
- **Authentication, PIN Hashing & RBAC:**
  - `server/src/security/pin.ts`: 4–8 digit numeric PINs hashed with `crypto.scryptSync(pin, salt, 64, { N: 16384, r: 8, p: 1 })` (`scrypt$<hex_salt>$<hex_hash>`) and verified via `crypto.timingSafeEqual`.
  - `server/src/routes/auth.routes.ts` & `server/src/middleware/auth.ts`: 32-byte opaque session tokens (`generateOpaqueToken`), SHA-256 hashed into `staff_sessions.token_hash`, sent in `HttpOnly`, `SameSite=Lax` cookie `rms_session` (plus Bearer fallback). Supports shared kitchen terminal login + `active_chef_id` switching.
  - RBAC permissions (`ROLE_PERMISSIONS` in `shared/src/permissions.ts`) are mirrored into `roles` and `role_permissions` by `seedBootstrapData` (`server/src/db/seed.ts`) and enforced server-side via `auth.requireRole(...)` and `auth.requirePermission(...)`.
  - Primary Owner (`is_primary_owner = 1`) is protected by partial unique index `idx_staff_single_primary_owner` and `canMutateStaffMember(...)`.
- **Customer & Reservation Session Isolation:**
  - Customer QR sessions use opaque 32-byte tokens (`X-Customer-Session` header, SHA-256 hashed in `customer_sessions.session_token_hash`), scoped per table QR (`table_qr_tokens`).
  - Public reservation status/cancel uses `X-Reservation-Token` (`reservations.public_access_token_hash`).
  - Socket.IO (`server/src/app.ts`) authenticates cookies/tokens on handshake and joins isolated rooms: `role:<ROLE>`, `staff:<id>`, `customer:<sessionId>`, `reservation:<id>`.
- **Orders, Kitchen, Waiter & Tables:**
  - Server-side pricing & totals in integer minor units (`shared/src/billing.ts`: `toMinorUnits`/`fromMinorUnits`/`calculateBillTotals`) inside `BEGIN IMMEDIATE` transactions (`order.service.ts`).
  - Kitchen transitions validate `VALID_KITCHEN_TRANSITIONS`, `canChefModifyOrder`, and optimistic `version` checks (`kitchen.routes.ts`).
- **Billing, Payments, Receipts & Financial Audit:**
  - `billing.service.ts` enforces one active (non-`VOID`) bill per order, `INDIVIDUAL` and `COMBINED_TABLE` billing, integer minor-unit math, manual verification (`SUBMITTED_FOR_VERIFICATION` → `VERIFIED`/`REJECTED`), cash confirmation (`OWNER`/`ADMIN` only), immutable `payment_verifications` and `receipts.snapshot_json`, and `audit_logs`.
- **Inventory, Reports & Notifications:**
  - Manual-only inventory (`inventory.service.ts`) with immutable `inventory_movements` and deduplicated active `low_stock_alerts`.
  - Financial reports (`reports.service.ts`) aggregate in minor units over UTC `YYYY-MM-DD`, strictly excluding `VOID` bills and unverified/rejected payments.
  - Persistent notifications (`notification.service.ts`) deduplicate via `dedup_key` and route strictly to authorized staff/role/customer scopes.
- **Offline Queue, IndexedDB/Dexie & Synchronization:**
  - Client uses `vite-plugin-pwa` (`Workbox` `NetworkOnly` for `/api/*`, `/socket.io/*`, `/uploads/*evidence*`) and Dexie v2 (`client/src/lib/offlineDb.ts`) with 16 stores (`syncOutbox`, `menuSnapshots`, `resolvedTables`, `customerSessions`, `customerCarts`, etc.) storing zero plaintext PINs or financial credentials.
  - `client/src/lib/syncEngine.ts` uses an in-memory `WeakMap` mutex lock, exponential backoff (`1s`–`30s`) for network/5xx, `CONFLICT` classification for `401`/`403`/`409`, permanent `FAILED` for `400`/`404`, and explicitly blocks `CONFIRM_CASH_PAYMENT`, `VERIFY_ONLINE_PAYMENT`, `SETTLE_REFUND`, `ISSUE_PAID_RECEIPT`, and `APPLY_DISCOUNT` offline.
  - Server enforces idempotency and conflict persistence via `offline_sync_records` (`idempotency.service.ts`, `sync.routes.ts`) and per-table `client_mutation_id` unique constraints.
- **Existing Automated Tests:**
  - `shared`: 1 test file (`permissions.test.ts`, 7 tests).
  - `server`: 9 test files (`auth.test.ts`, `phase2-owner.test.ts`, `phase3-menu-ordering.test.ts`, `phase4-kitchen-waiter.test.ts`, `phase5-billing-payments.test.ts`, `phase5-audit.test.ts`, `phase6-reservations-feedback.test.ts`, `phase7-systems.test.ts`, `phase8-offline-sync.test.ts`, 30 tests total) using `createApp({ dbPath: ':memory:' })`, `supertest`, and `socket.io-client`.
  - `client`: 9 test files (22 tests total) using Vitest, React Testing Library, JSDOM, and `fake-indexeddb`.

---

## 2. SQLite-Specific Dependencies (VERIFIED FACTS)

A full scan of `server/src/**` identified **~402** `db.prepare(...)` / `db.exec(...)` call sites across 23 service/route/infrastructure files. Specific SQLite dependencies that MUST be refactored:

| Dependency Category | Current SQLite Usage (Verified) | Files Affected | PostgreSQL Migration Requirement |
|---|---|---|---|
| **Synchronous Driver** | `import { DatabaseSync } from 'node:sqlite'`; synchronous `.prepare().get/all/run()` & `.exec()` | All 23 server DB/service/route files + `app.ts` + `index.ts` + 9 server tests | Replace with async `pg` (`Pool` / `PoolClient`) or `postgres` (`postgres.js`); make services, routes, middleware, `createApp()`, and tests `async/await`. |
| **Express 4 Async Errors** | `express@^4.21.2` does not automatically forward rejected Promises from `async` route handlers to the error middleware | All 18 files in `server/src/routes/` | Wrap `async` handlers with an `asyncHandler` helper (or upgrade Express in a separate scoped step) so DB rejections do not cause unhandled rejections/hung requests. |
| **SQLite PRAGMAs** | `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000` | `server/src/db/connection.ts` | Remove PRAGMAs; FKs are always enforced in PostgreSQL; use `statement_timeout` / `lock_timeout` on pool connections instead of `busy_timeout`. |
| **Transaction Locking** | `db.exec('BEGIN IMMEDIATE;')` (31 occurrences) | `migrator.ts`, `seed.ts`, `billing.service.ts`, `order.service.ts`, `order-request.service.ts`, `inventory.service.ts`, `reservation.service.ts`, `feedback.service.ts`, `kitchen.routes.ts`, `waiter.routes.ts`, `menu.routes.ts`, `staff.routes.ts`, `tables.routes.ts`, `admin-orders.routes.ts` | Replace with `BEGIN` on a dedicated pooled transaction client + explicit row-level locks (`SELECT ... FOR UPDATE`) or `SERIALIZABLE`/`REPEATABLE READ` + retry where needed. |
| **Positional Placeholders** | `?` parameter binding in every query | All 23 DB/service/route files | Convert to `$1, $2, ...` (or query helper translating/parameterizing cleanly). |
| **Upsert / Ignore Syntax** | `INSERT OR IGNORE INTO ...` (4 occurrences: `seed.ts` x3, `notification.service.ts` x1) | `seed.ts`, `notification.service.ts` | Replace with PostgreSQL `INSERT INTO ... ON CONFLICT (...) DO NOTHING` (returning rows with `RETURNING *` to check whether inserted). |
| **Row Mutation Count** | `result.changes === 0` / `Number(res.changes ?? 0)` (13 occurrences) | `kitchen.routes.ts`, `waiter.routes.ts`, `billing.service.ts`, `idempotency.service.ts`, `inventory.service.ts`, `notification.service.ts`, `order-request.service.ts`, `reservation.service.ts` | Replace with `result.rowCount === 0` (in `pg`) or `RETURNING id`. |
| **SQLite Date String Slicing** | `substr(created_at, 1, 10) BETWEEN ? AND ?` / `= ?` / `>= ?` (7 occurrences) | `reports.service.ts`, `billing.service.ts`, `feedback.service.ts`, `order.service.ts`, `admin-orders.routes.ts`, `settings.routes.ts` | With `TIMESTAMPTZ` columns, replace `substr(...)` with explicit UTC range bounds (`created_at >= $1::timestamptz AND created_at < $2::timestamptz`) or `(created_at AT TIME ZONE 'UTC')::date` so B-tree indexes are used! |
| **Natural Table Sort** | `ORDER BY length(t.table_number) ASC, t.table_number ASC` | `tables.routes.ts`, `waiter.routes.ts` | `length()` works in PostgreSQL (`char_length()` preferred), so compatible as-is. |
| **SQLite Type Storage** | Booleans stored as `INTEGER` (`0`/`1`), timestamps as `TEXT`, money/quantities as `REAL`, JSON as `TEXT` (`*_json`, `allowed_spice_levels`) | `001`–`008` migrations & row mappers | Convert cleanly to native `BOOLEAN`, `TIMESTAMPTZ`, `NUMERIC(12,2)`/`NUMERIC(14,3)`, `JSONB`, `UUID` (see Section 3). |
| **Code Generation Race** | `SELECT COUNT(*) AS cnt FROM orders/bills/payments/receipts/reservations WHERE ... LIKE ?` | `order.service.ts`, `billing.service.ts`, `reservation.service.ts`, `order-request.service.ts` | Under SQLite `BEGIN IMMEDIATE` (single writer lock), `COUNT(*)` is serialized; under concurrent PostgreSQL transactions, two transactions could read the same `COUNT(*)` (suffix prevents PK collision, but sequence numbers could duplicate). Use PostgreSQL `SEQUENCE` or atomic counter table. |

---

## 3. Proposed PostgreSQL Schema Strategy (RECOMMENDATIONS)

### 3.1 Data Type Mapping
- **Primary & Foreign Keys (`id`, `*_id`):** `UUID` (`id UUID PRIMARY KEY DEFAULT gen_random_uuid()` or app-supplied `crypto.randomUUID()`). Preserves exact compatibility with client-generated UUIDs.
- **Booleans (`is_active`, `is_primary_owner`, `is_available`, `is_default`, `is_read`, `service_charge_enabled`, `is_enabled`, `spice_enabled`, `is_override`):** Convert from `INTEGER CHECK (x IN (0,1))` to PostgreSQL `BOOLEAN` (`true`/`false`). Update TypeScript row mappers to read `Boolean(r.is_active)` cleanly (or handle `boolean | number`).
- **Timestamps (`created_at`, `updated_at`, `expires_at`, `revoked_at`, `verified_at`, etc.):** Convert from ISO-8601 `TEXT` to `TIMESTAMPTZ`. Preserve UTC normalization (`new Date().toISOString()`) in JS and compare using UTC bounds in reporting.
- **Monetary Amounts (`subtotal`, `discount_amount`, `vat_amount`, `service_charge_amount`, `total_amount`, `base_price`, `price_delta`, `unit_price`, `line_total`, `amount`):** Convert from `REAL` (64-bit IEEE float) to `NUMERIC(12, 2)` (exact decimal arithmetic, zero float drift) while keeping minor-unit (`toMinorUnits`/`fromMinorUnits`) calculations in `@rms/shared` and server services. *(Note: `node-postgres` returns `NUMERIC` as strings by default; add a safe parser or explicit `Number(r.total_amount)`—which the existing mappers already do!)*
- **Inventory Quantities (`current_quantity`, `min_threshold`, `delta_quantity`, `previous_quantity`, `new_quantity`):** Convert from `REAL` to `NUMERIC(14, 3)` (matching existing `roundQty` 3-decimal precision).
- **JSON Columns (`addons_json`, `details_json`, `payload_json`, `snapshot_json`, `previous_snapshot_json`, `proposed_snapshot_json`, `resulting_snapshot_json`, `response_json`, `allowed_spice_levels`):** Convert from `TEXT` to `JSONB` (enforces valid JSON at DB level and allows GIN indexing if ever needed).

### 3.2 Constraints, Partial Indexes & Concurrency Controls
Preserve every SQLite constraint and partial unique index natively in PostgreSQL:
- `idx_staff_single_primary_owner`: `CREATE UNIQUE INDEX idx_staff_single_primary_owner ON staff (is_primary_owner) WHERE is_primary_owner = true;`
- `idx_inv_move_mutation`: `CREATE UNIQUE INDEX idx_inv_move_mutation ON inventory_movements (client_mutation_id) WHERE client_mutation_id IS NOT NULL;`
- `idx_low_stock_active_unique`: `CREATE UNIQUE INDEX idx_low_stock_active_unique ON low_stock_alerts (ingredient_id) WHERE status = 'ACTIVE';`
- `idx_notifications_dedup`: `CREATE UNIQUE INDEX idx_notifications_dedup ON notifications (dedup_key) WHERE dedup_key IS NOT NULL;`
- `idx_order_requests_pending_unique`: `CREATE UNIQUE INDEX idx_order_requests_pending_unique ON order_requests (order_id) WHERE status = 'PENDING';`
- `idx_order_requests_mutation` & `idx_order_requests_number`: Same partial `WHERE ... IS NOT NULL` unique indexes.
- Add **new PostgreSQL hardening constraints/indexes**:
  - Partial unique index on active bill-order mapping or keep `bill_orders` + lock target `orders` rows with `SELECT ... FOR UPDATE` inside `createBillForOrders` so two concurrent checkout requests for the same order cannot both pass the `alreadyBilled` check under PostgreSQL `READ COMMITTED`!
  - `SELECT ... FOR UPDATE` on:
    - `orders` (during `claim`, `transition`, `reject`, `serve`, `createBillForOrders`, `decideOrderChangeRequest`)
    - `bills` and `payments` (during `submitCustomerPayment`, `verifyOnlinePayment`, `confirmCashPayment`, `applyDiscountToBill`)
    - `ingredients` (during `adjustIngredientStock`, `updateIngredient`)
    - `reservations` and overlapping `reservations` / `restaurant_tables` (during `approveReservation`, `assignReservationTable`, `checkInReservation`)
    - `order_requests` (during `decideOrderChangeRequest`)
  - **Sequential Code Generation (`ORD-YYYYMMDD-###`, `BILL-...`, `PAY-...`, `RCP-...`, `RSV-...`, `REQ-...`, `ADJ-...`):** Replace `SELECT COUNT(*)` with a small PostgreSQL counter table `daily_sequences(prefix TEXT, seq_date DATE, last_val INTEGER, PRIMARY KEY (prefix, seq_date))` updated atomically via `INSERT ... ON CONFLICT (prefix, seq_date) DO UPDATE SET last_val = daily_sequences.last_val + 1 RETURNING last_val`.

---

## 4. Supabase Integration Design (RECOMMENDATIONS & UNVERIFIED ASSUMPTIONS)

### 4.1 Authentication Strategy: Keep Existing PIN/Session Auth (CRITICAL RECOMMENDATION)
- **Do NOT replace the existing PIN/session system with Supabase Auth (`auth.users`).**
  - **Why:**
    1. Staff log in with short numeric PINs (4–8 digits) + username, hashed via `scrypt` (`server/src/security/pin.ts`)—Supabase Auth is email/phone/OAuth oriented and would break shared kitchen terminal login + fast `active_chef_id` PIN switching.
    2. Customers have **zero account registration**—they use table QR tokens (`table_qr_tokens`) and ephemeral `X-Customer-Session` tokens (`customer_sessions`), while reservation guests use `X-Reservation-Token`.
    3. RBAC (`ROLE_PERMISSIONS`), Primary Owner protection, `staff_sessions` cookie (`HttpOnly`, `SameSite=Lax`), and Socket.IO room authorization already enforce every endpoint cleanly.
- **Database Access Architecture:**
  - Keep the Express + Socket.IO Node.js server as the **exclusive** database client and authorization gateway.
  - **Do NOT expose tables directly from the React client to Supabase PostgREST (`@supabase/supabase-js` in browser)**—customer isolation, staff RBAC, payment verification, and `offline_sync_records` idempotency all depend on server-side domain validation and atomic transactions.

### 4.2 Connectivity, Pooling & RLS Posture
- **Driver Recommendation:** Use `pg` (`node-postgres` `Pool`) with SSL enabled (`ssl: { rejectUnauthorized: true }` or Supabase CA cert if required).
- **Supabase Connection Pooling:**
  - For a persistent Node.js Express + Socket.IO server, use Supabase **Supavisor Session Mode** (`port 5432` on pooler or direct connection if IPv6/IPv4-addon enabled) OR **Transaction Mode** (`port 6543` with `prepare: false` / unnamed statements if using `postgres.js`). Note: `pg` `Pool` works seamlessly with **Session Mode (port 5432)** for `SET LOCAL`, prepared statements, and multi-statement `BEGIN ... COMMIT` transactions. (Verify exact pooler host/port for project `jaaekqbtaogejedyzyje` before cutover.)
- **Row-Level Security (RLS) Defense-in-Depth:**
  - Because Supabase exposes PostgREST (`anon` / `authenticated` JWT roles) on the `public` schema by default, **enable RLS on ALL 31 tables in PostgreSQL with NO permissive `anon`/`authenticated` policies** (default-deny) — or place RMS tables in a dedicated schema (`rms`) not exposed via Supabase Data API!
  - Backend connects using a dedicated least-privilege PostgreSQL role (or `postgres` service DB connection string stored **only** in server environment variables, never in `client/`).
- **Environment Variables (No Secrets Stored or Committed):**
  - `DATABASE_URL` (server-only PostgreSQL connection URI)
  - `DATABASE_SSL` (`true` in production)
  - `DB_POOL_MAX` (e.g., `10`–`20` depending on Supabase plan connection limits — **UNVERIFIED ASSUMPTION**, check project `jaaekqbtaogejedyzyje` tier)
  - Retain `QR_SECRET`, `SESSION_TTL_HOURS`, `CLIENT_ORIGIN`, `UPLOAD_DIR` (or future object storage config).
- **File Storage Consideration (VERIFIED GAP / RECOMMENDATION):**
  - Currently, menu photos, logos, payment QRs, and `private_evidence` live on local disk (`server/uploads`, `server/private_evidence`). If deploying the Node server onto ephemeral hosting alongside Supabase, move uploads to **Supabase Storage** (one public bucket for menu/logos/payment QR, one **private** bucket for payment evidence proxied through `/api/evidence/:filename` using server-side RBAC/customer checks—never direct public URLs for evidence). If self-hosting on a single persistent VPS + Supabase DB, local disk remains viable if backed up.
- **Migration Tooling & Versioning:**
  - Adopt ordered SQL migrations (`server/src/db/migrations_pg/001_*.sql`, etc.) executed via a dedicated transactional Postgres migrator (recording into `schema_migrations`) or `node-pg-migrate`, run as an explicit pre-start/deploy step rather than implicitly on every serverless cold start.

---

## 5. Offline Synchronization Compatibility Assessment

- **Offline Order Creation & Sync:** Fully compatible. Client generates UUID `clientMutationId`, snapshots `expectedMenuVersion` and `expectedItems` in Dexie v2 `syncOutbox`, and submits `POST /api/public/orders` or `POST /api/waiter/orders` upon reconnect. PostgreSQL `UNIQUE (client_mutation_id)` + `offline_sync_records` guarantees exact replay semantics.
- **Exactly-Once Processing & Duplicate Prevention:** Preserved via:
  1. `UNIQUE` constraints on `client_mutation_id` in `orders`, `bills`, `payments`, `reservations`, `inventory_movements` (partial), `order_requests` (partial), and `offline_sync_records`.
  2. Cross-actor check (`actor_key !== actorKey` → `409 DUPLICATE_CONFLICT`) inside `idempotency.service.ts` and `inventory.service.ts`.
  3. **Important PostgreSQL Requirement:** Wrap idempotent check + insert inside a single transaction or handle PostgreSQL unique violation error code `23505` gracefully so two simultaneous retries with the exact same `clientMutationId` never leak a raw 500 error.
- **Multi-Device Synchronization:** Handled by the central PostgreSQL database + Express + Socket.IO server. *(Clarification: Disconnected devices do **not** synchronize directly with each other peer-to-peer while offline; all reconciliation flows through the authoritative PostgreSQL server upon reconnection.)*
- **Conflict Persistence & Explicit Resolution:** Preserved via `offline_sync_records` (`CONFLICT` status, `conflict_reason`, `response_json`, `resolved_at`, `resolved_by_staff_id`, `resolution_choice`), `POST /api/sync/conflicts/resolve`, and `audit_logs` (`OFFLINE_SYNC_CONFLICT_RESOLVED`).
- **Authorization Revalidation on Reconnect:** Preserved because every replayed outbox request hits Express middleware (`attachSession` → `staff_sessions` check, `resolveCustomerSessionByToken`, `requireRole`, `requirePermission`), returning `401`/`403` (`AUTH_REVOKED` conflict in `syncEngine.ts`) if a staff member was disabled, role changed, or session expired/revoked while offline.
- **Offline Financial Restrictions:** Preserved by client blocks (`syncEngine.ts` `BLOCKED_FINANCIAL_OPERATIONS`, `CustomerPaymentModal.tsx`, `AdminPaymentsSection.tsx`, `AdminReportsSection.tsx`, `WaiterPortalPage.tsx`) and server endpoint `POST /api/sync/financial-blocked` (`403 FINANCIAL_BLOCKED`).

---

## 6. Risks and Mitigation

| Risk | Severity | Impact | Mitigation |
|---|---|---|---|
| **Sync-to-Async Refactor Regression** (`node:sqlite` → `pg`) | High | Missed `await` causes silent promise bugs, race conditions, or unhandled Express 4 rejections | Introduce a typed async `DbClient` interface, enable strict ESLint/TS rules (`@typescript-eslint/no-floating-promises`), wrap all routes with `asyncHandler`, and pass all 30+ server tests against Postgres. |
| **PostgreSQL `READ COMMITTED` Lost Updates / Double Billing** | Critical | SQLite's `BEGIN IMMEDIATE` serialized all writers; under Postgres `READ COMMITTED`, concurrent bill creation, payment approvals, or reservation approvals could pass `SELECT` checks simultaneously | Use `SELECT ... FOR UPDATE` on parent rows (`orders`, `bills`, `payments`, `ingredients`, `reservations`, `restaurant_tables`) + keep `WHERE version = $expectedVersion` optimistic locks + unique indexes. |
| **Uncheckpointed SQLite WAL Data Loss During Data Export** | High | Copying `restaurant.db` alone misses `844 KB` in `restaurant.db-wal` | Run `PRAGMA wal_checkpoint(TRUNCATE);` cleanly on a stopped server before exporting data, and verify row counts pre/post export. |
| **Supabase PostgREST Public Exposure of Sensitive Tables** | Critical | `staff.pin_hash`, `staff_sessions.token_hash`, `table_qr_tokens.qr_token`, `payments`, `audit_logs` would be queryable if RLS is off on `public` schema | Enable RLS on every table with zero `anon`/`authenticated` policies (or isolate tables in non-exposed schema `rms`). |
| **Numeric / Boolean Serialization Drift** | Medium | `pg` returns `NUMERIC` as strings and `TIMESTAMPTZ` as `Date` objects | Normalize in a lightweight DB adapter / mappers (`Number(...)` for money/qty, `.toISOString()` for timestamps, `Boolean(...)` for flags) and verify with billing/report minor-unit tests. |
| **Sequential Code Generation Collision** (`COUNT(*)`) | Medium | Concurrent orders/bills could generate duplicate `ORD-YYYYMMDD-001-*` prefixes | Replace `COUNT(*)` with atomic PostgreSQL `daily_sequences` upsert returning `last_val`. |
| **Local Disk Uploads on Ephemeral Compute** | Medium | Menu images or private payment evidence lost on redeploy | Keep local disk only on persistent host OR migrate uploads to Supabase Storage with private bucket proxied by `/api/evidence/:filename`. |

---

## 7. Phased Migration Plan (10 Phases)

1. **Phase 1 — PostgreSQL Schema Design:** Author `001`–`008` consolidated PostgreSQL DDL (`UUID`, `BOOLEAN`, `TIMESTAMPTZ`, `NUMERIC`, `JSONB`, `daily_sequences`, partial unique indexes, RLS default-deny).
2. **Phase 2 — SQLite-to-PostgreSQL Data Mapping:** Define deterministic export/transform script mapping `0/1` → `boolean`, ISO strings → `timestamptz`, `*_json` → `jsonb`, and validating FK topological order.
3. **Phase 3 — Backend Database Abstraction Changes:** Build an async `DbAdapter` / `TxClient` abstraction (`queryOne`, `queryAll`, `execute`, `withTransaction`), replacing `DatabaseSync` across all 23 server files and adding Express 4 `asyncHandler`.
4. **Phase 4 — Transaction & Concurrency Conversion:** Convert all 31 `BEGIN IMMEDIATE` blocks to `withTransaction`, adding `SELECT ... FOR UPDATE` locks, `23505` idempotency handling, and `daily_sequences`.
5. **Phase 5 — Authentication & RBAC Verification:** Verify `scrypt` PIN hashing, `staff_sessions` cookie auth, `active_chef_id` switching, `customer_sessions`, `table_qr_tokens`, Socket.IO room auth, and Primary Owner protection against PostgreSQL.
6. **Phase 6 — Offline Synchronization Compatibility Verification:** Test `clientMutationId` idempotency, `menuVersion` conflicts, `VERSION_MISMATCH`, `INVENTORY_CONFLICT`, `AUTH_REVOKED`, and `offline_sync_records` resolution against live/local PostgreSQL.
7. **Phase 7 — Data Migration & Integrity Validation:** Stop writes, checkpoint SQLite WAL (`PRAGMA wal_checkpoint(TRUNCATE)`), take immutable SQLite backup, import into Supabase (`jaaekqbtaogejedyzyje`), and run checksum/row-count/FK/financial-sum reconciliation.
8. **Phase 8 — Regression Testing:** Run full `shared`, `server` (all 9 suites + new concurrency tests), and `client` (all 9 suites) against PostgreSQL, plus staging E2E smoke tests.
9. **Phase 9 — Rollback & Recovery Rehearsal:** Verify pre-cutover SQLite snapshot restoration and Supabase PITR/dump restore before production cutover.
10. **Phase 10 — Production Cutover:** Short maintenance window → final WAL checkpoint & delta sync → switch `DATABASE_URL` to Supabase PostgreSQL → verify `/api/health`, login, QR menu, order→kitchen→waiter→bill→payment→receipt flow, and monitor logs/pools.

---

## 8. Testing Strategy (RECOMMENDATIONS)
- **Dual-Mode / Containerized Postgres Test Harness:** Run the existing 9 server integration test files (30 tests) against a local/Docker PostgreSQL instance (or ephemeral test schema per Vitest file) to match production behavior 1:1.
- **Concurrency & Lock Contention Tests (New):** Add parallel `Promise.all` tests in PostgreSQL for:
  - Concurrent `createBillForOrders` on the same order (must allow 1, reject 2nd with `409`).
  - Concurrent `verifyOnlinePayment` / `confirmCashPayment` on the same bill/payment.
  - Concurrent offline replay of identical `clientMutationId` (one inserts, second returns cached idempotent response without `23505` error).
  - Concurrent `approveReservation` on overlapping table slots.
- **Reporting & Precision Tests:** Verify `reports.service.ts` UTC date filtering with `TIMESTAMPTZ` across midnight boundaries (e.g., `23:59:59Z` vs `00:00:00Z`) and minor-unit parity between SQLite and PostgreSQL.
- **Client & PWA Regression:** Keep `client` Vitest suite (22 tests) and add end-to-end verification once Phase 9 starts.

---

## 9. Rollback Strategy (RECOMMENDATIONS)
- **Pre-Cutover Snapshot:** Before switching traffic, stop the Node server, run `PRAGMA wal_checkpoint(TRUNCATE)`, and archive `restaurant.db` + `uploads/` + `private_evidence/` with SHA-256 checksums.
- **Immediate Cutback Window (Before Irreversible Post-Cutover Divergence):** Because the backend remains a single Node API, keeping an intact pre-cutover SQLite backup allows instant reversion if smoke tests fail immediately after deployment (before new live orders accumulate).
- **Post-Cutover Data Safety:** Once live orders/payments occur on Supabase PostgreSQL, do **not** blind-revert to the stale SQLite file (which would drop live transactions). Instead, use Supabase **Point-in-Time Recovery (PITR) / automated daily backups** and pre-migration `pg_dump` snapshots, or export newly created Postgres rows for reconciliation if emergency fallback is ever required.

---

## 10. Unresolved Questions & Items Requiring Live Supabase Verification (`jaaekqbtaogejedyzyje`)

Because Supabase MCP was unavailable in this read-only audit, the following **UNVERIFIED ASSUMPTIONS** must be checked before starting migration execution:
1. **Supabase Plan & Connection Limits (`jaaekqbtaogejedyzyje`):** Free/Pro tier direct connection vs Supavisor Session Mode (`port 5432`) vs Transaction Mode (`port 6543`) limits, and whether PITR is enabled on this project.
2. **Database Region & Latency:** Confirm Supabase project `jaaekqbtaogejedyzyje` region relative to the restaurant server host (local LAN/VPS vs cloud) — high WAN latency impacts synchronous POS requests and offline sync bursts.
3. **Network / IPv4 Compatibility:** Confirm whether the Node host has IPv6 or requires Supabase's IPv4-compatible Supavisor pooler endpoint.
4. **Deployment Topology & Media Storage:** Confirm whether the production RMS server will run on a persistent local/VPS server (keeping disk `uploads`/`private_evidence`) or cloud container hosting (requiring migration to Supabase Storage buckets).
5. **Existing Data in `server/data/restaurant.db`:** Confirm whether `server/data/restaurant.db` contains real pilot data to migrate or only development/seed data, and whether `jaaekqbtaogejedyzyje` already has any tables/data.
6. **Time Zone Expectations for Reports:** Confirm whether UTC calendar date reporting (`REPORTING_TIMEZONE_RULE` in `reports.service.ts`) remains the intended behavior or if Asia/Kathmandu (`+05:45`) day-boundary reporting is desired later.
