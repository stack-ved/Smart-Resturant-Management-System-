# RMS — Stage 2 PostgreSQL Migration Design Document (Corrected)

- **Target System:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Target Database:** Supabase PostgreSQL 17.12 (`resturant`, ref `jaaekqbtaogejedyzyje`, private schema `rms`)
- **Migration SQL Artifact:** `server/src/db/migrations_pg/001_initial_pg_schema.sql`
- **Status:** Stage 2 Corrected Migration Package (Ready for Independent Review; Unexecuted; SQLite & App Source Untouched)

---

## 1. Confirmed Architecture, Hosting & Connectivity Decisions

1. **Private Schema Isolation (`rms`):**
   - All **40** PostgreSQL tables (**39** application tables including `daily_sequences` + **`1`** `schema_migrations` metadata table) live in `rms`, excluded from Supabase PostgREST Data API *Exposed schemas* with automatic exposure disabled.
   - `public.rls_auto_enable()` `EXECUTE` has already been revoked from `PUBLIC`, `anon`, `authenticated`, and `service_role`.
   - `PUBLIC`, `anon`, `authenticated`, and `service_role` receive zero privileges on `rms`.
2. **Backend-Only Database Gateway (`Render Free + Express + pg Pool`):**
   - React 19 + Vite PWA (`client/`) NEVER connects to PostgreSQL or Supabase Data API.
   - Express + Socket.IO (hosted on Render Free for dev/demo) is the sole database gateway, authenticating directly as **`rms_app`** (`LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) via **Supavisor Session Mode**:
     - **Host:** `aws-1-ap-northeast-1.pooler.supabase.com`
     - **Port:** `5432`
     - **Database:** `postgres`
     - **Username (Runtime App Role):** `rms_app.jaaekqbtaogejedyzyje` *(distinct from migration/admin role `postgres.jaaekqbtaogejedyzyje`)*
     - **Least-Privilege Authentication Guarantee:** Direct `rms_app` login keeps `session_user = current_user = 'rms_app'` (`NOBYPASSRLS`), eliminating `RESET ROLE` escalation. Authenticating via `postgres` + `SET ROLE rms_app` is NOT equivalent because `session_user` remains `postgres` (`rolbypassrls = true`) and would re-escalate on `RESET ROLE` or `DISCARD ALL`. Supavisor Session Mode acceptance of `rms_app.jaaekqbtaogejedyzyje` must be verified immediately after setting the out-of-band password prior to Stage 3.
     - *(No passwords or credentials are stored in repository files; configured via out-of-band env secrets.)*
   - Cap Node `pg.Pool` at `max: 10–15` (Supabase `Nano` compute allows `max_connections = 60`).
3. **Media Storage (`Supabase Storage`):**
   - Public bucket **`rms-public`**: logos, categories, menu item photos, payment QR images.
   - Private bucket **`rms-private`**: customer payment evidence images, accessed strictly through the authenticated Express `/api/evidence/:filename` RBAC/customer-session proxy (never direct public URLs).
4. **Authentication & RBAC Preservation (No Supabase Auth):**
   - Preserve `scrypt` PIN hashing (`server/src/security/pin.ts`), SHA-256 `staff_sessions` + `HttpOnly` `rms_session` cookies, shared kitchen `active_chef_id` switching, `table_qr_tokens`, `X-Customer-Session`, `X-Reservation-Token`, RBAC (`shared/src/permissions.ts`), Primary Owner protection, and Socket.IO room authorization.
5. **Bootstrap Data Preservation Strategy (Transactional Import for Later Stage):**
   - Preserve exact existing SQLite bootstrap records from `server/data/restaurant.db` (after stopping any Node process and running `PRAGMA wal_checkpoint(TRUNCATE);` to flush all `205` pending WAL frames):
     - `rms.roles` (`4` rows)
     - `rms.role_permissions` (`70` rows)
     - `rms.staff` (`1` Primary Owner row, preserving exact `id`, `username`, `role`, and existing `scrypt` `pin_hash` — never regenerating or resetting the PIN hash or printing secrets)
     - `rms.restaurant_settings` (`1` `'default'` row preserving original settings)
     - `rms.payment_configs` (`4` rows preserving original configs)
     - No customer/order/financial operational records require migration (`0` rows across the 33 operational tables).
   - Import runs inside a single `postgres`-owned transaction (`BEGIN ... COMMIT`) in FK topological order (`roles` → `role_permissions` → `staff` → `restaurant_settings` → `payment_configs`) using idempotent `ON CONFLICT (...) DO NOTHING` (with `SELECT ... FROM rms.staff WHERE is_primary_owner = true` verification so an existing SQLite Primary Owner account + exact `scrypt` `pin_hash` are preserved cleanly without regenerating keys or resetting PINs). Verify exact post-import counts (`4, 70, 1, 1, 4`) and non-secret parity before opening `rms_app` traffic.
6. **Driver & Express 4 Async Refactor Strategy (Planned for Stage 3/4):**
   - Replace synchronous `node:sqlite` (`DatabaseSync`, `~402` call sites across 23 files) with async `DbAdapter` / `TxClient` (`pg.Pool` / `pg.PoolClient`).
   - Wrap all Express `4.21.2` handlers in `asyncHandler`, convert `?` → `$1, $2, ...`, `INSERT OR IGNORE` → `ON CONFLICT DO NOTHING`, and `result.changes === 0` → `result.rowCount === 0` (or `RETURNING`).

---

## 2. Concurrency, Global Lock Order & Conversion of All 34 `BEGIN IMMEDIATE` Blocks (+1 Missing TX Fix)

Under PostgreSQL `READ COMMITTED`, concurrent read-then-write operations require explicit row locks (`FOR UPDATE`) acquired in a **strict global lock hierarchy** (and sorted ascending `id` order within any table) to prevent lost updates and `40P01` deadlocks:

**Authoritative Global Lock Acquisition Hierarchy:**
`pg_advisory_xact_lock(client_mutation_id)` *(when idempotent)* → `restaurant_tables` → `orders` → `order_requests` → `bills` → `payments` → `reservations` → `ingredients` → `staff` → `daily_sequences`

### 2.1 Daily Sequence Acquisition Rule (`rms.daily_sequences`)
- Always allocate `daily_sequences` **last** (step 9 of the global lock order, after parent business row locks are already held) so counter locks stay sub-millisecond.
- When a single transaction generates **multiple** business references (e.g., `confirmCashPayment` generating `PAY` and `RCP`), always allocate them in fixed deterministic sequence order (`BILL` → `PAY` → `RCP` → `RSV` → `REQ` → `ADJ`) so concurrent multi-reference transactions never invert row-lock order on `(prefix, biz_date)`.
- Concurrent sequence safety: PostgreSQL `INSERT ... ON CONFLICT (prefix, biz_date) DO UPDATE ... RETURNING` acquires an exclusive row lock on the target `(prefix, biz_date)` tuple (and handles initial-row speculative insertion races safely), so concurrent transactions serialize on the counter row and can never allocate duplicate sequence numbers.
- Database trigger `trg_daily_sequences_monotonic` (`rms.prevent_daily_sequence_regression()`, firing `BEFORE INSERT OR UPDATE`) enforces `NEW.last_val = 1` on initial `INSERT` (matching RLS `rms_app_insert WITH CHECK (last_val = 1)`) and forbids both `(prefix, biz_date)` mutation and `last_val` decreases (`NEW.last_val < OLD.last_val` raises `check_violation`) on `UPDATE`.
- Upsert query (using `Asia/Kathmandu` calendar date):
  ```sql
  INSERT INTO rms.daily_sequences (prefix, biz_date, last_val, updated_at)
  VALUES ($1, (now() AT TIME ZONE 'Asia/Kathmandu')::date, 1, now())
  ON CONFLICT (prefix, biz_date) DO UPDATE
    SET last_val = rms.daily_sequences.last_val + 1,
        updated_at = now()
  RETURNING last_val, to_char(biz_date, 'YYYYMMDD') AS date_part;
  ```

### 2.2 Complete Inventory of All 34 Existing `BEGIN IMMEDIATE` Blocks + 1 Missing Transaction

| # | Source File & Line | Workflow / Endpoint | PostgreSQL `withTransaction` + Locking & Constraint Strategy |
|---|---|---|---|
| 1 | `migrator.ts:46` | Migration runner (`runMigrations`) | Runs under `postgres` in `BEGIN ... COMMIT`, recording into `rms.schema_migrations`. |
| 2 | `seed.ts:17` | `seedBootstrapData` | Under `rms_app`, verify the 4 `roles` and 70 `role_permissions` via `SELECT` only (`postgres` owns/imports `role_permissions` during migration/bootstrap); `ON CONFLICT DO NOTHING` on `restaurant_settings` and `payment_configs`; guarded primary-owner check (`SELECT ... FOR UPDATE`). |
| 3 | `order.service.ts:464` | `createValidatedOrder` | Advisory lock on `clientMutationId` → validate menu & `expectedMenuVersion` → lock `restaurant_tables` (`FOR UPDATE`) → allocate `ORD` in `daily_sequences` → insert `orders` + `order_items` + `order_activity_logs` + `offline_sync_records` `'APPLIED'`. |
| 4 | `kitchen.routes.ts:166` | `POST /api/kitchen/orders/:id/claim` | Advisory lock → `SELECT ... FROM rms.orders WHERE id = $1 FOR UPDATE` → verify `expectedVersion` & claimability → update `orders` + `chef_assignments` + `order_activity_logs`. |
| 5 | `kitchen.routes.ts:359` | `POST /api/kitchen/orders/:id/transition` | Advisory lock → `SELECT ... FROM rms.orders WHERE id = $1 FOR UPDATE` → validate `canChefModifyOrder`, `expectedVersion`, `isValidKitchenTransition` → update status/version. |
| 6 | `kitchen.routes.ts:514` | `POST /api/kitchen/orders/:id/reject` | Advisory lock → `SELECT ... FROM rms.orders WHERE id = $1 FOR UPDATE` → verify `expectedVersion` → update `REJECTED`, attribution, logs. |
| **35 (FIX)** | `kitchen.routes.ts:593–669` | **`PATCH /api/kitchen/orders/:id/priority`** *(missing TX & ignored `expectedVersion`)* | **Stage 3/4 REQUIRED FIX:** Wrap inside `withTransaction`, run `pg_advisory_xact_lock` + `SAVEPOINT` if `clientMutationId` is sent, lock `SELECT * FROM rms.orders WHERE id = $1 FOR UPDATE`, validate `expectedVersion !== undefined && existing.version !== expectedVersion` (`409 VERSION_MISMATCH`), and `UPDATE rms.orders SET priority_rank = $1, version = version + 1, updated_at = now() WHERE id = $2 AND version = $3` + `order_activity_logs` insert atomically. |
| 7 | `waiter.routes.ts:313` | `POST /api/waiter/orders/:id/serve` | Advisory lock → `SELECT ... FROM rms.orders WHERE id = $1 FOR UPDATE` → verify `READY` & `expectedVersion` → set `SERVED`, `served_by_staff_id`. |
| 8 | `admin-orders.routes.ts:117` | `POST /api/admin/orders/:id/assign-chef` | `SELECT ... FROM rms.orders WHERE id = $1 FOR UPDATE` → close active `chef_assignments`, update `orders.assigned_chef_id`, insert new assignment + log. |
| 9 | `billing.service.ts:349` | `createBillForOrders` | Advisory lock (if `clientMutationId`) → lock `restaurant_tables` (`FOR UPDATE`) → lock target `orders` (`ORDER BY id FOR UPDATE`) → check `bill_orders` (`is_active_bill = true`) → allocate `BILL` in `daily_sequences` → insert `bills` + `bill_orders` (trigger-derived `is_active_bill` + `idx_bill_orders_active_order` enforce uniqueness). |
| 10 | `billing.service.ts:520` | `applyDiscountToBill` | Lock `bills` (`WHERE id = $1 FOR UPDATE`) → verify non-`VOID`/non-`PAID` & no pending `SUBMITTED_FOR_VERIFICATION` payment → insert `discounts` + recalculate `bills`. |
| 11 | `billing.service.ts:681` | `submitCustomerPayment` | Advisory lock → lock `bills` (`WHERE id = $1 FOR UPDATE`) → check remaining balance & `idx_payments_noncash_ref_active` → allocate `PAY` in `daily_sequences` → insert `payments` + `payment_verifications`. |
| 12 | `billing.service.ts:861` | `verifyOnlinePayment` | Lock `bills` FIRST (`FOR UPDATE`) → lock `payments` (`FOR UPDATE`) → update payment & recompute bill (`PAID`/`PARTIALLY_PAID`) → if newly `PAID`, allocate `RCP` in `daily_sequences` & insert `receipts` + `payment_verifications`. |
| 13 | `billing.service.ts:983` | `confirmCashPayment` | Lock `bills` (`FOR UPDATE`) → lock pending/open `payments` (`FOR UPDATE`) → allocate `PAY` then `RCP` in `daily_sequences` (fixed order) → update/insert `VERIFIED` cash payment, `payment_verifications`, `bills`, and `receipts`. |
| 14 | `order-request.service.ts:504` | `createCustomerOrderChangeRequest` | Advisory lock → lock `orders` (`FOR UPDATE`) → verify eligibility → allocate `REQ` in `daily_sequences` → insert `order_requests` (`idx_order_requests_pending_unique`) + `order_request_history`. |
| 15 | `order-request.service.ts:839` | `decideOrderChangeRequest` | Lock `orders` (`FOR UPDATE`) → `order_requests` (`FOR UPDATE`) → active `bills` (`FOR UPDATE`, if linked) → update request/items/bill → if adjustment needed, allocate `ADJ` in `daily_sequences` & insert `financial_adjustments` (`PENDING`, unset settlement fields; for auto-settled `BILL_VOIDED`/`BILL_RECALCULATED` follow immediately with in-TX `UPDATE ... SET status = 'SETTLED', settled_by_staff_id = $staffId, settled_at = now()`) → insert `order_request_history` + `order_activity_logs`. |
| 16 | `inventory.service.ts:274` | `createIngredient` | Insert `ingredients`, initial `inventory_movements`, active `low_stock_alerts` atomically. |
| 17 | `inventory.service.ts:378` | `updateIngredient` | Lock `ingredients` (`FOR UPDATE`) → verify `expectedVersion` → update ingredient + reconcile `low_stock_alerts`. |
| 18 | `inventory.service.ts:500` | `adjustIngredientStock` | Advisory lock → lock `ingredients` (`FOR UPDATE`) → verify `expectedVersion` & non-negative stock → update `ingredients`, insert `inventory_movements`, reconcile `low_stock_alerts`. |
| 19 | `reservation.service.ts:428` | `createPublicReservation` | Advisory lock → allocate `RSV` in `daily_sequences` → insert `reservations` + `reservation_status_history`. |
| 20 | `reservation.service.ts:536` | `approveReservation` | Lock `restaurant_tables` (`FOR UPDATE`) → lock `reservations` (`FOR UPDATE`) → verify overlap in `Asia/Kathmandu` & `OWNER`/`ADMIN` authority if `overrideConflict` → insert `reservation_table_assignments` (`slot_range`, guarded by `ex_res_table_no_overlap` & `trg_res_assign_override_guard`) → update `reservations` + `reservation_status_history`. |
| 21 | `reservation.service.ts:678` | `rejectReservation` | Lock `reservations` (`FOR UPDATE`) → deactivate assignments → set `REJECTED` + history. |
| 22 | `reservation.service.ts:764` | `assignReservationTable` | Lock old & new `restaurant_tables` sorted by UUID (`ORDER BY id FOR UPDATE`) → lock `reservations` (`FOR UPDATE`) → verify overlap & override authority → insert `reservation_table_assignments` + history. |
| 23 | `reservation.service.ts:884` | `updateReservationDetails` | If `table_id IS NOT NULL`, lock `restaurant_tables` (`FOR UPDATE`) → lock `reservations` (`FOR UPDATE`) → recompute `slot_range` and re-validate `reservation_table_assignments` (`is_override = false`). |
| 24 | `reservation.service.ts:1007` | `cancelReservation` | Lock `reservations` (`FOR UPDATE`) → deactivate `reservation_table_assignments` → set `CANCELLED` + history. |
| 25 | `reservation.service.ts:1099` | `checkInReservation` | Lock `restaurant_tables` (`FOR UPDATE`) → lock `reservations` (`FOR UPDATE`) → verify `OWNER`/`ADMIN` if override → set table `OCCUPIED`, update assignment/reservation/history. |
| 26 | `reservation.service.ts:1254` | `completeReservation` | Lock `reservations` (`FOR UPDATE`) → deactivate assignments → set `COMPLETED` + history. |
| 27 | `feedback.service.ts:85` | `submitCustomerFeedback` | Lock `orders` (`FOR UPDATE`, verify served/completed & ownership) → insert `customer_reviews` + `menu_item_ratings`. |
| 28 | `tables.routes.ts:156` | `POST /api/admin/tables` | Insert `restaurant_tables` + `table_qr_tokens` atomically. |
| 29 | `tables.routes.ts:326` | `POST /api/admin/tables/merge` | Lock `[parentTableId, ...childTableIds]` (`ORDER BY id FOR UPDATE`) → re-verify non-merged → update children `MERGED`, insert `table_merges`, update parent `OCCUPIED` if active orders exist. |
| 30 | `tables.routes.ts:412` | `POST /api/admin/tables/:parentTableId/separate` | Lock parent + children (`ORDER BY id FOR UPDATE`) → restore `AVAILABLE`/`OCCUPIED`, set `table_merges.unmerged_at`. |
| 31 | `menu.routes.ts:344` | `POST /api/admin/menu/categories/reorder` | Lock/update `food_categories.sort_order` in deterministic order (`ORDER BY id`). |
| 32 | `menu.routes.ts:440` | `POST /api/admin/menu/items` | Insert `menu_items` + `menu_item_sizes` + `menu_item_addons` atomically. |
| 33 | `menu.routes.ts:545` | `PUT /api/admin/menu/items/:id` | Lock `menu_items` (`FOR UPDATE`) → update item + replace `menu_item_sizes` / `menu_item_addons`. |
| 34 | `staff.routes.ts:155` | `PATCH /api/admin/staff/:id` | Lock `staff` (`FOR UPDATE`) → verify Primary Owner rules → update staff + revoke active `staff_sessions` if disabled. |

### 2.3 Retry & Post-Commit Side-Effect Discipline
- Whole-transaction retry in `withTransaction` runs **ONLY** for PostgreSQL SQLSTATE **`40001`** (`serialization_failure`) and **`40P01`** (`deadlock_detected`), max 3 attempts with jittered backoff (`20ms`–`100ms`).
- Business `409` conflicts, `check_violation` (`23514`), `insufficient_privilege` (`42501`), `exclusion_violation` (`23P01`), and `unique_violation` (`23505`) are **never** blindly retried.
- Socket.IO events (`io.emit` / `io.to(...).emit`) and external Storage calls run strictly **after** `COMMIT`.

---

## 3. Offline Synchronization Concurrency Protocol (Critical Fix: `pg_advisory_xact_lock` + `SAVEPOINT`)

### 3.1 Defect Identified in Draft Protocol & Chosen Solution
Inserting a `'PROCESSING'` row inside a business transaction creates a concurrency race: if the business check rolls back the transaction, the `'PROCESSING'` row disappears before a separate transaction records `'CONFLICT'`, allowing a concurrent retry with the same `client_mutation_id` to enter and execute concurrently.

**Recommended Protocol:** Serialize requests per `client_mutation_id` across **all** Express instances using a **transaction-scoped advisory lock (`pg_advisory_xact_lock`)** driven by PostgreSQL 17's built-in 64-bit `hashtextextended` over the canonical lowercase UUID (`hashtextextended('rms:offline_sync:' || $1::uuid::text, 0)`), combined with a **`SAVEPOINT`** inside the single transaction:

```sql
-- Step 1 (first statement after BEGIN): valid PG 17 64-bit transaction lock keyed by canonical mutation UUID
SELECT pg_advisory_xact_lock(hashtextextended('rms:offline_sync:' || $1::uuid::text, 0));

-- Step 2: check durable idempotency ledger while lock is held
SELECT status, http_status, response_json, actor_key
FROM rms.offline_sync_records
WHERE client_mutation_id = $1::uuid
LIMIT 1;
```

### 3.2 Complete 7-Case Lifecycle Walkthrough
1. **First Successful Request:**
   - Acquires `pg_advisory_xact_lock`, finds `0` rows in `offline_sync_records`.
   - Creates `SAVEPOINT before_domain_work`, acquires table locks in global hierarchy, executes domain writes, allocates `daily_sequences`, and inserts `'APPLIED'` into `rms.offline_sync_records` inside the **same** transaction.
   - `COMMIT` atomically persists both the business mutation and `'APPLIED'` result, and automatically releases `pg_advisory_xact_lock`.
2. **Concurrent Duplicate Request (Same `client_mutation_id`, Same or Different Express Instance):**
   - Calls `pg_advisory_xact_lock` and **blocks in PostgreSQL** (zero JS in-memory locks; zero intermediate `'PROCESSING'` rows).
   - Once Request 1 commits, Request 2 unblocks inside its transaction, reads the committed `rms.offline_sync_records` row, checks `actor_key` (mismatch → `409 DUPLICATE_CONFLICT`), and returns `{ ...response_json, duplicate: true }` without touching domain tables.
3. **Business Conflict (`409` — e.g., `VERSION_MISMATCH`, `MENU_PRICE_CHANGED`, `TABLE_CONFLICT`, `INVENTORY_CONFLICT`):**
   - Inside the still-active transaction holding `pg_advisory_xact_lock`, executes **`ROLLBACK TO SAVEPOINT before_domain_work`** (rolling back any partial domain changes), then executes `INSERT INTO rms.offline_sync_records (..., status = 'CONFLICT', http_status = 409, response_json = $conflictBody, ...) ON CONFLICT (client_mutation_id) DO NOTHING`, and **`COMMIT`s**.
   - **Zero race window:** Any queued duplicate wakes up only after `'CONFLICT'` is already committed!
4. **Unexpected Server Error (`500` / Exception / DB Crash):**
   - Entire transaction executes **`ROLLBACK`**: no business changes persist, no stale `'PROCESSING'` row exists, and PostgreSQL automatically releases `pg_advisory_xact_lock` so the client can safely retry.
5. **Network Interruption After `COMMIT`:**
   - Server committed both domain effect and `'APPLIED'` (or `'CONFLICT'`) row atomically; client retains the exact `clientMutationId` in Dexie `syncOutbox`.
6. **Retry After Successful Commit:**
   - Client replays `clientMutationId` → server acquires `pg_advisory_xact_lock`, reads `'APPLIED'`, verifies `actor_key`, returns `{ ...response_json, duplicate: true }` (no double order, payment, or inventory delta).
7. **Retry After Conflict:**
   - Server acquires `pg_advisory_xact_lock`, reads `'CONFLICT'`, verifies `actor_key`, and returns the previously recorded `CONFLICT` response (`{ ...response_json, duplicate: true }`) **without silently overwriting** the prior mutation record. User-initiated resubmission via `"REVIEW_AND_RESUBMIT"` issues a fresh `clientMutationId`.

*(Compatible with Supavisor Session Mode `:5432`, because `pg_advisory_xact_lock` is strictly transaction-scoped and never leaks across pooled sessions.)*

---

## 4. Database Trigger Guards: Bill-Orders, System RBAC, Financial Adjustments & Reservation Overrides

1. **Trigger-Enforced `bill_orders.is_active_bill` (`rms.sync_bill_order_active_flag`):**
   - `rms_app` receives ONLY `SELECT` and `INSERT (bill_id, order_id)` on `rms.bill_orders` (`UPDATE` and `DELETE` completely revoked, preserving historical bill-order associations permanently).
   - `trg_bill_orders_sync_active` (`BEFORE INSERT OR UPDATE ON rms.bill_orders`, `SECURITY DEFINER`, owned by `postgres`) verifies the parent bill exists and overwrites `NEW.is_active_bill := (v_bill_status <> 'VOID')`.
   - `trg_bills_prevent_unvoid` (`BEFORE UPDATE OF status ON rms.bills`) enforces the terminal `VOID` invariant (`VOID` cannot revert to non-`VOID`), while `trg_bills_sync_active_orders` (`AFTER UPDATE OF status ON rms.bills`) propagates `status <> 'VOID'` into `bill_orders.is_active_bill`. Because `sync_bill_order_active_flag()` runs as `SECURITY DEFINER` (`postgres`), restricted `rms_app` grants do not block trigger synchronization.
   - Partial unique index `idx_bill_orders_active_order (order_id) WHERE is_active_bill = true` guarantees an order can never belong to two active bills concurrently; and cancelled orders from voided bills are rejected for re-billing in `createBillForOrders`.
2. **System RBAC Role & Permission Immutability (`rms.roles`, `rms.role_permissions`):**
   - `rms_app` receives ONLY `SELECT, INSERT, UPDATE (description)` on `rms.roles` (`DELETE` and `name` updates revoked), and `trg_roles_protect_system` (`rms.protect_system_roles()`) blocks both deletion and renaming of `'OWNER'`, `'ADMIN'`, `'CHEF'`, and `'WAITER'` while preserving legitimate `description` updates.
   - `rms_app` receives ONLY **`SELECT`** on `rms.role_permissions` (`INSERT`/`UPDATE`/`DELETE` revoked; `rms_app_insert` policy removed), preventing runtime addition, modification, or deletion of system-role permissions. Migration owner `postgres` imports all 70 rows cleanly, and `trg_role_permissions_protect_system` (`rms.protect_system_role_permissions()`) protects existing rows against accidental `UPDATE` or `DELETE`.
3. **Financial Adjustment Lifecycle Enforcement (`rms.financial_adjustments`):**
   - Table constraint `chk_fin_adj_lifecycle_fields` + RLS `rms_app_insert` permit new inserts **only** as `status = 'PENDING'` with `settled_by_staff_id IS NULL AND settled_at IS NULL`.
   - Column-level `GRANT UPDATE (status, settled_by_staff_id, settled_at, note)`, RLS `rms_app_update`, and engine trigger `trg_fin_adj_lifecycle` (`rms.enforce_financial_adjustment_lifecycle()`) enforce `PENDING → SETTLED/CLOSED` transitions only, block reopening or modifying terminal (`SETTLED`/`CLOSED`) records, and reject changes to identity, reference (`bill_id`, `order_id`, `request_id`), type, or monetary fields (`amount`, `previous_total`, `new_total`, `verified_paid_amount`).
4. **Reservation Range Validity & Override Safeguards (`rms.reservation_table_assignments`):**
   - `chk_res_assign_slot_range_valid` validates at the database level that `slot_range` is non-empty (`NOT isempty(slot_range)`), uses `[)` half-open boundaries (`lower_inc = true AND upper_inc = false`), has non-null finite bounds (`NOT lower_inf AND NOT upper_inf`), and satisfies `lower(slot_range) < upper(slot_range)`.
   - `ex_res_table_no_overlap EXCLUDE USING gist (table_id WITH =, slot_range WITH &&) WHERE (is_active = true AND is_override = false)` prevents concurrent overlapping non-override assignments even if application checks race.
   - `chk_res_assign_override_reason` enforces `is_override = false` → `override_reason = ''`, and `is_override = true` → `length(btrim(override_reason)) >= 3 AND assigned_by_staff_id IS NOT NULL`.
   - `trg_res_assign_override_guard` (`BEFORE INSERT OR UPDATE`, `SECURITY DEFINER`) verifies `assigned_by_staff_id` is an active **`OWNER`** or **`ADMIN`** in `rms.staff` whenever `is_override = true`.
   - **Express Actor Authentication Requirement:** Because DB triggers verify `assigned_by_staff_id` against `rms.staff`, Express MUST authenticate the actual staff actor (`HttpOnly` `rms_session`), enforce `OWNER`/`ADMIN` RBAC authorization prior to any override call, and pass only the authenticated actor's `staff.id` into `assigned_by_staff_id` (never hardcoding or spoofing staff IDs). Existing routes (`POST /admin/reservations/:id/approve`, `PATCH /admin/reservations/:id/table`) require `OWNER`/`ADMIN`, `checkInReservation` enforces `OWNER`/`ADMIN` on overrides, and every override records `assigned_by_staff_id`, `assigned_at`, `reservation_status_history`, and `audit_logs` (`RESERVATION_CONFLICT_OVERRIDDEN`).
3. **Immutable Parent Foreign Keys (`ON DELETE RESTRICT`):**
   - All 7 immutable tables (`order_request_history`, `order_activity_logs`, `payment_verifications`, `receipts`, `reservation_status_history`, `inventory_movements`, `audit_logs`) prohibit `ON DELETE CASCADE` from parent orders/requests/payments/bills/reservations/ingredients, and `rms_app` has `DELETE` revoked on core parent entity tables (`orders`, `order_requests`, `bills`, `payments`, `reservations`, `ingredients`, `staff`).
4. **Confirmed `order_requests.financial_adjustment_id` Design:**
   - Verified in `007_phase7_systems.ts:40` that SQLite has no FK on `order_requests.financial_adjustment_id` (while `financial_adjustments.request_id` references `order_requests(id) ON DELETE SET NULL`). Keeping `financial_adjustment_id` as nullable `UUID` avoids circular insert cycles between the two tables.

---

## 5. `Asia/Kathmandu` Timezone & Reservation Buffer Behavior

1. **UTC Storage & Half-Open Business-Day Bounds (`[startUtc, endUtc)`):**
   - All instant timestamps stored as UTC `TIMESTAMPTZ`.
   - Business-day queries use `Asia/Kathmandu` (`UTC+05:45`, no DST):
     ```sql
     WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kathmandu')
       AND created_at <  (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kathmandu')
     ```
   - Stage 4 fixes required across existing routes/services:
     - `reports.service.ts`: replace UTC `substr(..., 1, 10)` and `REPORTING_TIMEZONE_RULE` with `[startUtc, endUtc)` in `Asia/Kathmandu`.
     - `settings.routes.ts:94` (`todayRevenue`): switch to `Asia/Kathmandu` today bounds **and** `JOIN rms.bills b ON b.id = p.bill_id WHERE b.status <> 'VOID'` so it matches `reports.service.ts`.
     - `admin-orders.routes.ts:194` (`completedTodayCount`): switch to `Asia/Kathmandu` `[startUtc, endUtc)`.
     - `order.service.ts:230`, `billing.service.ts:1319`, `feedback.service.ts:261,265`: replace `substr(..., 1, 10)` with `Asia/Kathmandu` bounds.
     - `daily_sequences`: `biz_date = (now() AT TIME ZONE 'Asia/Kathmandu')::date`.
2. **Reservation Parsing & Buffer Policy:**
   - Parse `reservation_date` (`DATE`) + `reservation_time` (`TIME`) explicitly in `+05:45` (`Asia/Kathmandu`), never host-local `new Date(y, m-1, d, h, min)`.
   - Compute `slot_range` as `[startUtc, startUtc + (duration_minutes + reservation_slot_buffer_minutes) * interval '1 minute')`.
   - **Buffer Change Policy (Confirmed):** Updating `reservation_slot_buffer_minutes` in `restaurant_settings` applies **only to new approvals/assignments**; previously approved `reservation_table_assignments.slot_range` rows retain their original snapshot slot ranges unless explicitly reassigned (`assignReservationTable`) or updated via administrative details edit (`updateReservationDetails`).

---

## 6. PostgreSQL `pg` Type & Adapter Normalization Rules (Stage 3/4 Spec)

Because `node-postgres` (`pg`) returns different JS runtime types than `node:sqlite`:

| Column Category | PG Type | `pg` Runtime Value | Stage 3/4 Adapter / Mapper Normalization Rule |
|---|---|---|---|
| Money (`subtotal`, `total_amount`, `amount`, `base_price`, `line_total`, etc.) | `NUMERIC(12,2)` | `string` (e.g. `"1250.50"`) | Parse decimal string directly to integer minor units (`toMinorUnitsFromDecimalString` / `toMinorUnits(Number(val))`); never accumulate via raw JS float addition. Format API output via `fromMinorUnits(minor)`. |
| Rates (`vat_percent`, `service_charge_percent`) | `NUMERIC(5,2)` | `string` | Convert cleanly via `Number(val)` and pass to `@rms/shared` `calculateBillTotals`. |
| Quantities (`current_quantity`, `min_threshold`, `delta_quantity`, etc.) | `NUMERIC(14,3)` | `string` | Normalize via `roundQty(Number(val))` (3-decimal precision). |
| Instants (`created_at`, `verified_at`, `expires_at`, etc.) | `TIMESTAMPTZ` | JS `Date` object | Normalize via `val instanceof Date ? val.toISOString() : String(val)` (preserving UTC ISO-8601 API contract). |
| Reservation `DATE` / `TIME` | `DATE` / `TIME` | `Date` (for `DATE` unless OID parser overridden) / `string` | Register custom `pg.types.setTypeParser(1082, v => v)` (`DATE` → `'YYYY-MM-DD'` string) so `pg` never shifts calendar dates by host timezone! |
| JSON (`addons_json`, `snapshot_json`, `details_json`, etc.) | `JSONB` | Parsed JS object/array | Use safe helper: `typeof val === 'string' ? JSON.parse(val) : (val ?? fallback)`. |
| Flags (`is_active`, `is_primary_owner`, `is_read`, etc.) | `BOOLEAN` | `boolean` | Normalize via `Boolean(val)` (supports `boolean` cleanly). |

---

## 7. Repeatable PostgreSQL 17 Test Strategy (Stage 5)

1. **Primary Automated Integration Environment (Local Docker PostgreSQL 17):**
   - Run `postgres:17-alpine` in Docker with a dedicated test DB / ephemeral per-file schema (`TEST_DATABASE_URL`) applying `001_initial_pg_schema.sql` identically before test runs and resetting tables cleanly between tests.
   - Verify **role enforcement** by running app queries strictly under `rms_app` (`NOBYPASSRLS`) rather than `postgres`.
2. **Required PostgreSQL Concurrency & Security Test Suites:**
   - **Transaction & Lock Contention (`Promise.all`):** double-billing prevention (`idx_bill_orders_active_order`), parallel online payment verification / cash confirmation (`bills FOR UPDATE`), parallel reservation overlaps (`ex_res_table_no_overlap` & `restaurant_tables FOR UPDATE`), parallel `PATCH /api/kitchen/orders/:id/priority` version conflict detection, and concurrent multi-reference `daily_sequences` allocation.
   - **Offline Idempotency Races:** simultaneous duplicate `clientMutationId` hitting `pg_advisory_xact_lock`, business `409` `SAVEPOINT` rollback + `'CONFLICT'` persistence, cross-actor `409 DUPLICATE_CONFLICT`, and retry-after-conflict fidelity.
   - **Security & Immutability:** `rms_app` rejected on `DELETE` for entity/financial tables, rejected on `UPDATE` for the 7 immutable tables, rejected on non-settlement column updates on `financial_adjustments`, rejected on direct `bill_orders.is_active_bill` manipulation, rejected on un-voiding a `VOID` bill, and rejected on unauthorized/empty-reason reservation overrides.
   - **Timezone & Precision:** `Asia/Kathmandu` `[startUtc, endUtc)` boundary tests around `18:15:00Z` (`00:00:00+05:45`) and integer minor-unit billing parity.
3. **Local Docker PG 17 vs Live Supabase Dev (`jaaekqbtaogejedyzyje`) Differences to Verify in Staging:**
   - Network transport: direct TCP locally vs TLS over **Supavisor Session Mode (`aws-1-ap-northeast-1.pooler.supabase.com:5432`)** on Supabase (including Nepal → Tokyo RTT latency and `Nano` `max_connections = 60` pool sizing).
   - Supabase-managed environment roles (`anon`, `authenticated`, `service_role`), `extensions` schema search_path, `supautils` restrictions, and Data API schema exclusion checks.
