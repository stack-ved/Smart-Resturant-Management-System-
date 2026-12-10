# RMS — Supabase PostgreSQL Migration: Second Technical Audit (`V2`)

- **Target System:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Project State:** Phases 1–8 completed; Phase 9 has not started (Read-Only Audit)
- **Target Supabase Project ID:** `jaaekqbtaogejedyzyje`
- **Previous Report Reviewed:** `SUPABASE_MIGRATION_READINESS_REPORT.md` (left unmodified per audit rules)
- **Audit Date:** 2026-12-07

> [!IMPORTANT]
> **Audit Epistemic Labels:**
> - **VERIFIED FACT:** Directly observed in local migration files (`001`–`008`), server source files, or runtime workspace layout.
> - **RECOMMENDATION:** Engineering design proposed for the PostgreSQL / Supabase target architecture.
> - **UNVERIFIED ASSUMPTION:** Live Supabase project (`jaaekqbtaogejedyzyje`) configuration/state that could not be inspected because no Supabase MCP server is connected in this session.

---

## 1. Corrections to `SUPABASE_MIGRATION_READINESS_REPORT.md` & Complete Database Inventory (VERIFIED FACTS)

Direct inspection of `server/src/db/migrations/001` through `008` revealed **three critical count/assumption discrepancies** in the initial report:

1. **Table Count Discrepancy:** The first report stated **"31 tables"**. The actual count across `001`–`008` is **39 tables** (34 created in `001_initial_schema.ts` including `schema_migrations`, +2 in `006_reservations_feedback.ts`, +3 in `007_phase7_systems.ts`).
2. **Transaction Block Count Discrepancy:** Direct scan shows **34** `BEGIN IMMEDIATE;` transaction blocks across 14 server files (not 31), plus one un-transacted single-statement update (`PATCH /api/kitchen/orders/:id/priority` in `kitchen.routes.ts`) that lacks an `expectedVersion` guard despite the schema defining `expectedVersion`.
3. **Reporting & Reservation Timezone Discrepancy:** Current reporting (`reports.service.ts`, `settings.routes.ts`, `admin-orders.routes.ts`) uses **UTC** calendar day slicing (`substr(..., 1, 10)`), while `reservation.service.ts` (`parseReservationStartMs`) uses the **Node host's local timezone** (`new Date(y, m-1, d, h, min)`). Moving to cloud/UTC hosting without `Asia/Kathmandu` normalization would shift both reports and reservation arrival windows by 5 hours 45 minutes.

### 1.1 Authoritative SQLite Schema Inventory (All 39 Tables)

| # | Table Name | Origin Migration | Primary Key | Foreign Keys (Target & `ON DELETE`) | Unique Constraints / Indexes / Partial Indexes |
|---|---|---|---|---|---|
| 1 | `schema_migrations` | `001` (also `migrator.ts`) | `id TEXT` | — | PK `id` |
| 2 | `roles` | `001` | `name TEXT` (`CHECK IN ('OWNER','ADMIN','CHEF','WAITER')`) | — | PK `name` |
| 3 | `role_permissions` | `001` | `(role_name, permission)` | `role_name -> roles(name) CASCADE` | Composite PK |
| 4 | `staff` | `001` | `id TEXT` | `role -> roles(name)` | `username UNIQUE`; partial unique `idx_staff_single_primary_owner ON staff(is_primary_owner) WHERE is_primary_owner = 1` |
| 5 | `staff_sessions` | `001` | `id TEXT` | `staff_id -> staff(id) CASCADE`, `active_chef_id -> staff(id) SET NULL` | `token_hash UNIQUE`; `idx_staff_sessions_staff_id`, `idx_staff_sessions_expires_at` |
| 6 | `restaurant_settings` | `001`, `+006`, `+008` | `id TEXT` (`CHECK (id = 'default')`) | — | PK `id`; added in `006`: `reservation_default_duration_minutes`, `reservation_slot_buffer_minutes`; added in `008`: `menu_version` |
| 7 | `restaurant_tables` | `001` | `id TEXT` | `merged_into_table_id -> restaurant_tables(id) SET NULL`, `assigned_waiter_id -> staff(id) SET NULL` | `table_number UNIQUE` |
| 8 | `table_qr_tokens` | `001` | `id TEXT` | `table_id -> restaurant_tables(id) CASCADE` | `table_id UNIQUE`, `qr_token UNIQUE`, `qr_token_hash UNIQUE` |
| 9 | `table_merges` | `001` | `id TEXT` | `parent_table_id -> restaurant_tables(id) CASCADE`, `child_table_id -> restaurant_tables(id) CASCADE`, `merged_by_staff_id -> staff(id) SET NULL` | PK `id` |
| 10 | `food_categories` | `001`, `+002` | `id TEXT` | — | PK `id`; added in `002`: `image_url` |
| 11 | `menu_items` | `001`, `+002` | `id TEXT` | `category_id -> food_categories(id) RESTRICT` | `idx_menu_items_category(category_id)`; added in `002`: `prep_time_minutes`, `spice_enabled`, `allowed_spice_levels` |
| 12 | `menu_item_sizes` | `001` | `id TEXT` | `menu_item_id -> menu_items(id) CASCADE` | PK `id` |
| 13 | `menu_item_addons` | `001`, `+002` | `id TEXT` | `menu_item_id -> menu_items(id) CASCADE` | PK `id`; added in `002`: `group_name_en`, `group_name_ne` |
| 14 | `customer_sessions` | `001` | `id TEXT` | `table_id -> restaurant_tables(id) RESTRICT` | `session_token_hash UNIQUE`; `idx_customer_sessions_table(table_id)` |
| 15 | `orders` | `001`, `+003` | `id TEXT` | `table_id -> restaurant_tables(id) RESTRICT`, `customer_session_id -> customer_sessions(id) SET NULL`, `placed_by_staff_id -> staff(id) SET NULL`, `assigned_chef_id -> staff(id) SET NULL`, `003: served_by_staff_id -> staff(id) SET NULL`, `003: rejected_by_staff_id -> staff(id) SET NULL` | `order_number UNIQUE`, `client_mutation_id UNIQUE`; `idx_orders_table_status(table_id, status)`, `idx_orders_created_at(created_at)` |
| 16 | `order_items` | `001` | `id TEXT` | `order_id -> orders(id) CASCADE`, `menu_item_id -> menu_items(id) RESTRICT` | `idx_order_items_order_id(order_id)` |
| 17 | `chef_assignments` | `001` | `id TEXT` | `order_id -> orders(id) CASCADE`, `chef_staff_id -> staff(id) RESTRICT`, `assigned_by_staff_id -> staff(id) SET NULL` | PK `id` |
| 18 | `order_requests` | `001`, `+007` | `id TEXT` | `order_id -> orders(id) CASCADE`, `requested_by_customer_session_id -> customer_sessions(id) SET NULL`, `reviewed_by_staff_id -> staff(id) SET NULL` | `007` partial uniques: `idx_order_requests_pending_unique(order_id) WHERE status = 'PENDING'`, `idx_order_requests_mutation(client_mutation_id) WHERE client_mutation_id IS NOT NULL`, `idx_order_requests_number(request_number) WHERE request_number IS NOT NULL` *(note: `financial_adjustment_id` has no DB FK constraint in `007`)* |
| 19 | `order_activity_logs` | `001` | `id TEXT` | `order_id -> orders(id) CASCADE` | `idx_order_activity_order_id(order_id)` (`actor_id` is un-constrained nullable `TEXT`) |
| 20 | `bills` | `001` | `id TEXT` | `table_id -> restaurant_tables(id) RESTRICT`, `customer_session_id -> customer_sessions(id) SET NULL`, `created_by_staff_id -> staff(id) SET NULL` | `bill_number UNIQUE`, `client_mutation_id UNIQUE`; `004: idx_bills_table_status(table_id, status)` |
| 21 | `bill_orders` | `001` | `(bill_id, order_id)` | `bill_id -> bills(id) CASCADE`, `order_id -> orders(id) RESTRICT` | Composite PK; `004: idx_bill_orders_order_id(order_id)` |
| 22 | `discounts` | `001`, `+004` | `id TEXT` | `bill_id -> bills(id) CASCADE`, `applied_by_staff_id -> staff(id) RESTRICT` | PK `id`; added in `004`: `valid_until` |
| 23 | `payment_configs` | `001` | `method TEXT` (`CHECK IN ('ESEWA','KHALTI','CASH','BANK_TRANSFER')`) | — | PK `method` |
| 24 | `payments` | `001`, `+005` | `id TEXT` | `bill_id -> bills(id) RESTRICT`, `verified_by_staff_id -> staff(id) SET NULL`, `005: submitted_by_customer_session_id -> customer_sessions(id) SET NULL` | `payment_number UNIQUE`, `client_mutation_id UNIQUE`; `idx_payments_bill_status(bill_id, status)`, `005: idx_payments_submitted_session(submitted_by_customer_session_id)` |
| 25 | `payment_verifications` | `001` | `id TEXT` | `payment_id -> payments(id) CASCADE`, `actor_staff_id -> staff(id) SET NULL` | PK `id` |
| 26 | `receipts` | `001` | `id TEXT` | `bill_id -> bills(id) RESTRICT`, `payment_id -> payments(id) SET NULL` | `receipt_number UNIQUE` |
| 27 | `reservations` | `001`, `+006` | `id TEXT` | `table_id -> restaurant_tables(id) SET NULL`, `reviewed_by_staff_id -> staff(id) SET NULL`, `006: checked_in_by_staff_id -> staff(id) SET NULL` | `reservation_number UNIQUE`; `idx_reservations_date_status(reservation_date, status)`; `006`: `idx_reservations_client_mutation_id UNIQUE`, `idx_reservations_public_token_hash UNIQUE`, `idx_reservations_table_date_status(table_id, reservation_date, status)` |
| 28 | `ingredients` | `001`, `+007` | `id TEXT` | `007: updated_by_staff_id -> staff(id) SET NULL` | PK `id`; added in `007`: `notes`, `updated_by_staff_id` |
| 29 | `inventory_movements` | `001`, `+007` | `id TEXT` | `ingredient_id -> ingredients(id) CASCADE`, `actor_staff_id -> staff(id) SET NULL` | `007`: `idx_inventory_movements_ing(ingredient_id, created_at DESC)`, partial unique `idx_inv_move_mutation(client_mutation_id) WHERE client_mutation_id IS NOT NULL` |
| 30 | `customer_reviews` | `001`, `+006` | `id TEXT` | `order_id -> orders(id) CASCADE`, `customer_session_id -> customer_sessions(id) SET NULL` | `order_id UNIQUE`; `006`: `idx_customer_reviews_created_at(created_at)` |
| 31 | `menu_item_ratings` | `001`, `+006` | `id TEXT` | `review_id -> customer_reviews(id) CASCADE`, `menu_item_id -> menu_items(id) CASCADE` | `006`: `idx_menu_item_ratings_unique_item(review_id, menu_item_id) UNIQUE` |
| 32 | `notifications` | `001`, `+007` | `id TEXT` | `target_staff_id -> staff(id) CASCADE`, `target_customer_session_id -> customer_sessions(id) CASCADE` | `007`: partial unique `idx_notifications_dedup(dedup_key) WHERE dedup_key IS NOT NULL`, `idx_notifications_role(target_role, is_read, created_at DESC)`, `idx_notifications_customer(target_customer_session_id, is_read, created_at DESC)` |
| 33 | `audit_logs` | `001` | `id TEXT` | `actor_staff_id -> staff(id) SET NULL` | `idx_audit_logs_created_at(created_at)` |
| 34 | `offline_sync_records` | `001`, `+008` | `id TEXT` | `008: resolved_by_staff_id -> staff(id) SET NULL` | `client_mutation_id UNIQUE`; `008`: `idx_offline_sync_entity(entity_type, entity_id, created_at DESC)`, `idx_offline_sync_status(status, created_at DESC)` |
| 35 | `reservation_status_history` | `006` | `id TEXT` | `reservation_id -> reservations(id) CASCADE`, `actor_staff_id -> staff(id) SET NULL` | `idx_reservation_history_res_id(reservation_id, created_at)` |
| 36 | `reservation_table_assignments` | `006` | `id TEXT` | `reservation_id -> reservations(id) CASCADE`, `table_id -> restaurant_tables(id) RESTRICT`, `assigned_by_staff_id -> staff(id) SET NULL` | `idx_reservation_table_assign_res(reservation_id, is_active)`, `idx_reservation_table_assign_tbl(table_id, is_active)` |
| 37 | `low_stock_alerts` | `007` | `id TEXT` | `ingredient_id -> ingredients(id) CASCADE` | Partial unique `idx_low_stock_active_unique(ingredient_id) WHERE status = 'ACTIVE'`; `idx_low_stock_status(status, triggered_at DESC)` |
| 38 | `order_request_history` | `007` | `id TEXT` | `request_id -> order_requests(id) CASCADE`, `order_id -> orders(id) CASCADE`, `actor_staff_id -> staff(id) SET NULL` | `idx_order_req_hist_req(request_id, created_at ASC)` |
| 39 | `financial_adjustments` | `007` | `id TEXT` | `bill_id -> bills(id) RESTRICT`, `order_id -> orders(id) RESTRICT`, `request_id -> order_requests(id) SET NULL`, `created_by_staff_id -> staff(id) SET NULL`, `settled_by_staff_id -> staff(id) SET NULL` | `adjustment_number UNIQUE`; `idx_fin_adj_bill(bill_id, created_at DESC)`, `idx_fin_adj_order(order_id, created_at DESC)` |

> [!NOTE]
> **Verified Schema Quirks:**
> - `006_reservations_feedback.ts` created `idx_reservations_client_mutation_id` as a full `UNIQUE` index (SQLite treats multiple `NULL`s as distinct; PostgreSQL `CREATE UNIQUE INDEX` also allows multiple `NULL`s by default, though `WHERE client_mutation_id IS NOT NULL` is recommended for clarity).
> - `007_phase7_systems.ts` added `order_requests.financial_adjustment_id TEXT` without a `REFERENCES financial_adjustments(id)` FK (because `financial_adjustments.request_id` already references `order_requests(id)`—a mutual reference). Keep `financial_adjustment_id` as nullable `UUID` (or `DEFERRABLE INITIALLY DEFERRED` FK) to avoid circular insert issues.

---

## 2. Identifier Compatibility Matrix (VERIFIED FACTS + RECOMMENDATIONS)

Inspection of all `INSERT` statements across `server/src/` confirms that **34 of 39 tables** use `crypto.randomUUID()` exclusively for their primary keys, while **5 tables** use non-UUID string primary keys and **4 polymorphic reference columns** can receive non-UUID strings (`'default'`, `'ESEWA'`, `'offline-blocked'`).

### 2.1 Non-UUID Primary Keys & Reference Columns (MUST Remain `TEXT`)

| Table / Column | Actual Runtime Values (Verified) | Recommended PostgreSQL Type | Rationale |
|---|---|---|---|
| `schema_migrations.id` | `'001_initial_schema'` .. `'008_phase8_offline_sync'` | `TEXT` | Migration identifier strings; never UUIDs. |
| `roles.name`, `role_permissions.role_name`, `staff.role` | `'OWNER'`, `'ADMIN'`, `'CHEF'`, `'WAITER'` | `TEXT` | Enum-constrained role names (`CHECK`). |
| `role_permissions.permission` | `'restaurant.settings.read'`, `'audit.read'`, etc. | `TEXT` | Dotted permission strings from `shared/src/permissions.ts`. |
| `restaurant_settings.id` | `'default'` (`CHECK (id = 'default')`) | `TEXT` | Singleton settings row literal `'default'`. |
| `payment_configs.method` | `'ESEWA'`, `'KHALTI'`, `'CASH'`, `'BANK_TRANSFER'` | `TEXT` | Enum-constrained payment method keys. |
| `table_qr_tokens.qr_token` | `tbl_<12-byte base64url>.<22-char hmac>` | `TEXT UNIQUE` | Signed opaque QR token; NOT a UUID. |
| `*_number` columns (`order_number`, `bill_number`, `payment_number`, `receipt_number`, `reservation_number`, `request_number`, `adjustment_number`) | Prefixed codes (`ORD-YYYYMMDD-001-XXXX`, `BILL-...`, `PAY-...`, `RCP-...`, `RSV-...`, `REQ-...`, `ADJ-...`) | `TEXT UNIQUE` | Human-readable sequential business codes. |
| `audit_logs.entity_id` | UUIDs **OR** `'default'` (`settings.routes.ts`, `reservation.routes.ts`) **OR** `'ESEWA'` (`billing.routes.ts:345`) **OR** `null` | `TEXT` | **CRITICAL:** Converting `audit_logs.entity_id` to `UUID` would fail on `'default'` and payment method audits! Must remain `TEXT`. |
| `offline_sync_records.entity_id` | UUIDs **OR** `'offline-blocked'` (`sync.routes.ts:49`) **OR** `clientMutationId` | `TEXT` | **CRITICAL:** Must remain `TEXT` so synthetic conflict/blocked records never fail UUID cast. |
| `notifications.entity_id`, `notifications.dedup_key` | UUIDs, prefixed dedup strings (`ord_created:...`, `low_stock:...`) | `TEXT` | Polymorphic entity reference + composite string dedup key. |
| `order_activity_logs.actor_id` | `staff.id` (UUID), `customer_session.id` (UUID), or `null` | `UUID` (nullable) or `TEXT` | Currently always UUID or `NULL` (verified in `order.service.ts`, `kitchen.routes.ts`, `waiter.routes.ts`, `admin-orders.routes.ts`, `order-request.service.ts`). Keeping `TEXT` or validated `UUID` is safe; `TEXT` is zero-risk if system actors ever use string IDs. |
| `offline_sync_records.client_device_id`, `actor_key` | `'browser'`, `'staff:<uuid>'`, `'customer:<uuid>'`, `'customer:public'` | `TEXT` | Prefixed string keys. |
| `*.client_mutation_id` (`orders`, `bills`, `payments`, `reservations`, `inventory_movements`, `order_requests`, `offline_sync_records`) | `crypto.randomUUID()` or Zod `.uuid()` from client | `UUID` (with `TEXT` compatibility check during migration) | Verified all generators use `crypto.randomUUID()` and Zod schemas validate `.uuid()`. Safe as `UUID` once existing SQLite rows are regex-verified (`^[0-9a-fA-F-]{36}$`) prior to import. |

### 2.2 UUID-Backed Tables (Safe to Convert `TEXT` → `UUID` After Pre-Import Validation)
All remaining 34 operational entity tables (`staff`, `staff_sessions`, `restaurant_tables`, `table_qr_tokens`, `table_merges`, `food_categories`, `menu_items`, `menu_item_sizes`, `menu_item_addons`, `customer_sessions`, `orders`, `order_items`, `chef_assignments`, `order_requests`, `order_request_history`, `order_activity_logs`, `bills`, `bill_orders`, `discounts`, `payments`, `payment_verifications`, `receipts`, `reservations`, `reservation_status_history`, `reservation_table_assignments`, `ingredients`, `inventory_movements`, `low_stock_alerts`, `customer_reviews`, `menu_item_ratings`, `notifications`, `audit_logs`, `offline_sync_records`, `financial_adjustments`) generate every PK and FK via `crypto.randomUUID()` (note `menu.routes.ts:578,588` accepts `sz.id ?? crypto.randomUUID()` where Zod `MenuItemSizeInputSchema` / `MenuItemAddonInputSchema` enforces `.uuid().optional()`).
- **Safe Conversion Rule:** Before migrating `server/data/restaurant.db`, run a read-only validation query asserting every PK/FK in these 34 tables matches UUID v4 format; only convert to PostgreSQL `UUID` if 100% pass (otherwise map deterministic legacy IDs or retain `TEXT`).

---

## 3. Transaction & Concurrency Design (RECOMMENDATIONS)

SQLite's `BEGIN IMMEDIATE;` (used in **34** places) acquires a single-writer database lock immediately. PostgreSQL defaults to `READ COMMITTED`, where `BEGIN` acquires **no** table/row lock until rows are locked explicitly. Under `READ COMMITTED`, concurrent read-then-write flows will suffer **phantom reads and lost updates** unless explicit row locking and constraints are added.

### 3.1 Global Lock Acquisition Order (Deadlock Prevention)
To prevent PostgreSQL `40P01` (`deadlock_detected`) across overlapping workflows, every multi-row transaction **MUST** acquire `FOR UPDATE` row locks in this strict hierarchy (and in ascending `id` order within any table):
1. `restaurant_tables` (`ORDER BY id FOR UPDATE`)
2. `orders` (`ORDER BY id FOR UPDATE`)
3. `order_requests` (`FOR UPDATE`)
4. `bills` (`FOR UPDATE`)
5. `payments` (`FOR UPDATE`)
6. `reservations` (`ORDER BY id FOR UPDATE`)
7. `ingredients` (`ORDER BY id FOR UPDATE`)
8. `staff` / `staff_sessions` (`FOR UPDATE`)

### 3.2 Domain-by-Domain Locking, Constraints & Retry Rules

| Workflow (Files) | SQLite Mechanism | PostgreSQL Locking & Constraint Design | Retry / Error Behavior |
|---|---|---|---|
| **Double Billing Prevention** (`billing.service.ts:349`) | `BEGIN IMMEDIATE` + `SELECT ... bill_orders JOIN bills WHERE status != 'VOID'` | 1. Lock target `restaurant_tables` row (`FOR UPDATE`).<br>2. Lock all `orders` in `uniqueOrderIds` sorted by `id` (`SELECT ... FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`).<br>3. Check `bill_orders` joined to `bills WHERE status <> 'VOID'`.<br>4. **DB Invariant Hardening:** Maintain `active_bill_order_locks` or a generated/maintained `bill_orders.is_active_bill BOOLEAN` updated when `bills.status` becomes `'VOID'`, with `CREATE UNIQUE INDEX idx_bill_orders_active_order ON bill_orders(order_id) WHERE is_active_bill = true;` so double-billing is impossible even if a code path forgets `FOR UPDATE`. | Concurrent 2nd request waits on `orders FOR UPDATE`, then sees active bill and throws `409 Conflict` (no retry). |
| **Payment Verification & Cash Confirmation** (`billing.service.ts:520,681,861,983`) | `BEGIN IMMEDIATE` + `WHERE id = ? AND version = ?` | 1. Lock parent `bills` row FIRST (`SELECT * FROM bills WHERE id = $1 FOR UPDATE`)—prevents concurrent discount application, order-modification approval, or two payments over-paying the same bill.<br>2. Lock target `payments` row (`FOR UPDATE`) when verifying/confirming.<br>3. Keep `WHERE id = $1 AND version = $2` check.<br>4. Enforce partial unique index on `payments(bill_id, method, lower(transaction_reference)) WHERE method <> 'CASH' AND status IN ('SUBMITTED_FOR_VERIFICATION','VERIFIED')`. | Version mismatch or already-verified status returns `409 Conflict`. `applyDiscountToBill` blocks if `SUBMITTED_FOR_VERIFICATION` payment exists under the `bills` lock. |
| **Inventory Adjustments** (`inventory.service.ts:274,378,500`) | `BEGIN IMMEDIATE` + `WHERE id = ? AND version = ?` | 1. Lock `SELECT * FROM ingredients WHERE id = $1 FOR UPDATE`.<br>2. Verify `expectedVersion`, non-negative balance, and `client_mutation_id` idempotency inside the same transaction.<br>3. Keep `idx_low_stock_active_unique ON low_stock_alerts(ingredient_id) WHERE status = 'ACTIVE'` and `idx_inv_move_mutation`. | Stale `expectedVersion` → `409 INVENTORY_CONFLICT` (recorded in `offline_sync_records` after rollback). |
| **Kitchen State Transitions & Priority** (`kitchen.routes.ts:166,359,514` + `637`) | `BEGIN IMMEDIATE` + `WHERE id = ? AND version = ?` | 1. Lock `SELECT * FROM orders WHERE id = $1 FOR UPDATE`.<br>2. Check `canChefModifyOrder`, `expectedVersion`, `isValidKitchenTransition`.<br>3. **Fix Gap on `/priority` (`kitchen.routes.ts:525`):** Wrap `PATCH /orders/:id/priority` in a transaction with `SELECT ... FOR UPDATE` and enforce `expectedVersion` if provided (schema already accepts it). | Concurrent claim/transition waits on `orders FOR UPDATE`, then detects version/assignment change and returns `409` + persists `CONFLICT` in `offline_sync_records`. |
| **Waiter Serve, Table Occupancy, Merge/Separate** (`waiter.routes.ts:313`, `tables.routes.ts:156,326,412`) | `BEGIN IMMEDIATE` + `WHERE id = ? AND version = ?` | 1. Table merge/separate/occupancy: lock `restaurant_tables` rows in sorted `id` order (`FOR UPDATE`).<br>2. Waiter serve: lock `orders` row (`FOR UPDATE`), verify `status = 'READY'` and `expectedVersion`. | Stale table/order version returns `409 TABLE_CONFLICT` / `VERSION_MISMATCH`. |
| **Order Change Request Decisions** (`order-request.service.ts:504,839`) | `BEGIN IMMEDIATE` + `WHERE id = ? AND version = ?` | Lock in global order: `orders` (`FOR UPDATE`) → `order_requests` (`FOR UPDATE`) → active `bills` (`FOR UPDATE` if linked). Prevents concurrent payment verification or kitchen completion while approving a cancel/modify request. | Stale `expectedVersion` or already-decided request returns `409`. |
| **Daily Reference Numbers** (`ORD-`, `BILL-`, `PAY-`, `RCP-`, `RSV-`, `REQ-`, `ADJ-`) | `SELECT COUNT(*) WHERE col LIKE 'PREFIX-YYYYMMDD-%'` + 2-byte random hex suffix | Under concurrent Postgres transactions, two transactions read the same `COUNT(*)`. **Recommendation:** Add `daily_sequences(prefix TEXT, biz_date DATE, last_val INTEGER NOT NULL, PRIMARY KEY (prefix, biz_date))` and allocate via `INSERT INTO daily_sequences(prefix, biz_date, last_val) VALUES ($1, $2, 1) ON CONFLICT (prefix, biz_date) DO UPDATE SET last_val = daily_sequences.last_val + 1 RETURNING last_val;` inside the transaction (using `Asia/Kathmandu` `biz_date`). Keep random hex suffix or remove if pure monotonic desired; keep `UNIQUE` constraint on all `*_number` columns. | Atomic per `(prefix, biz_date)`; row lock held only for the tiny upsert duration at end of transaction. |
| **Transient Serialization / Deadlock Retry** | SQLite `busy_timeout = 5000` | In `withTransaction`, retry **only** on PostgreSQL `40001` (`serialization_failure`) or `40P01` (`deadlock_detected`) up to 3 attempts with jittered backoff (`20ms`–`100ms`), **only** when the transaction hasn't emitted sockets/side-effects yet (all Socket.IO & audit emits already occur after `COMMIT`). | Never retry business `409` conflicts or `23505` domain errors blindly. |

### 3.3 Reservation Concurrency Solution (Critical Fix)
In `reservation.service.ts` (`approveReservation`, `assignReservationTable`, `updateReservationDetails`, `checkInReservation`), checking `SELECT ... FROM reservations WHERE table_id = ? AND status = 'APPROVED'` inside PostgreSQL `READ COMMITTED` is **unsafe** without locking the **parent table** because two concurrent transactions approving two different pending reservations (`R1` and `R2`) for the same `table_id` will not block on each other's `reservations` rows.

**Exact Two-Layer PostgreSQL Solution:**
1. **Transaction Serialization Anchor (`restaurant_tables FOR UPDATE`):**
   - In `approveReservation`, `assignReservationTable`, `checkInReservation`, and `updateReservationDetails` (when `status = 'APPROVED'` and `table_id IS NOT NULL`), immediately acquire `SELECT * FROM restaurant_tables WHERE id = $1 FOR UPDATE` (plus if `assignReservationTable` moves from `old_table_id` to `new_table_id`, lock both table IDs in sorted UUID order).
   - Once the target `restaurant_tables` row lock is held, **no other transaction** can concurrently approve, assign, check-in, or merge that table until `COMMIT` or `ROLLBACK`.
2. **PostgreSQL Exclusion Constraint (Safety Net for Non-Overridden Bookings):**
   - Store computed UTC slot range `slot_range TSTZRANGE` (computed from `Asia/Kathmandu` `reservation_date + reservation_time` to `duration_minutes + slot_buffer_minutes`) and `is_override BOOLEAN` on `reservation_table_assignments` (`WHERE is_active = true AND is_override = false`).
   - With `btree_gist` extension enabled:
     ```sql
     ALTER TABLE reservation_table_assignments
       ADD CONSTRAINT ex_res_table_no_overlap
       EXCLUDE USING gist (table_id WITH =, slot_range WITH &&)
       WHERE (is_active = true AND is_override = false);
     ```
   - This enforces overlap protection at the database engine level for all standard approvals while still preserving Owner/Admin manual conflict overrides (`is_override = true`) required by Phase 6!
   - *(Note: Verify whether changing `reservation_slot_buffer_minutes` in `restaurant_settings` should update `slot_range` or apply only to new/re-evaluated bookings—see Unresolved Questions.)*

---

## 4. Explicit Supabase Security & Privilege Architecture (RECOMMENDATIONS)

> [!CAUTION]
> **Critical PostgreSQL/Supabase Principle:** Enabling Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) does **NOT** restrict the `postgres` role or any role with `SUPERUSER` or `BYPASSRLS`! In Supabase, `postgres` has `BYPASSRLS`. Furthermore, any table in the `public` schema is automatically exposed over Supabase's PostgREST Data API (`anon` and `authenticated` roles) unless locked down or moved to a non-exposed schema.

### 4.1 Schema Isolation & Exposure Design
- **Recommended Schema:** Create a dedicated schema **`rms`** (or keep in `public` ONLY if `public` is removed from Supabase `db_schemas`—moving to `rms` is cleaner and explicit).
- **Supabase Data API Configuration:** Keep Supabase PostgREST `Exposed schemas` limited to `public` (empty or non-sensitive) and **do NOT expose `rms`** to PostgREST/GraphQL. This guarantees `anon` and `authenticated` JWT keys in the browser can never query `staff.pin_hash`, `staff_sessions.token_hash`, `customer_sessions.session_token_hash`, `table_qr_tokens.qr_token`, `payments`, or `audit_logs`.

### 4.2 Database Roles, Privileges & RLS
1. **Admin/Migration Role (`postgres`, only for CI/manual migrations):** Used strictly during schema migrations; never used by the running Express application if avoidable.
2. **Dedicated Least-Privilege Runtime Role (`rms_app`):**
   - `CREATE ROLE rms_app LOGIN PASSWORD '<secret>' NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`
   - `REVOKE ALL ON SCHEMA public FROM PUBLIC;`
   - `REVOKE ALL ON ALL TABLES IN SCHEMA rms FROM anon, authenticated, PUBLIC;`
   - `GRANT USAGE ON SCHEMA rms TO rms_app;`
   - `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA rms TO rms_app;` (Wait: on **immutable audit/ledger tables**—`audit_logs`, `order_activity_logs`, `payment_verifications`, `inventory_movements`, `reservation_status_history`, `order_request_history`, `receipts`—grant **ONLY `SELECT, INSERT`** to `rms_app`, revoking `UPDATE, DELETE` at the DB privilege layer!)
3. **Defense-in-Depth RLS Policies:**
   - Enable `ALTER TABLE rms.<table> ENABLE ROW LEVEL SECURITY;` on all 39 tables.
   - Create **zero** policies for `anon` and `authenticated` (strict default-deny).
   - For `rms_app` (which has `NOBYPASSRLS`): add explicit server policies (e.g., `CREATE POLICY rms_app_all ON rms.orders FOR ALL TO rms_app USING (true) WITH CHECK (true);`), OR if adopting future per-session GUC checks (`SET LOCAL app.actor_type = ...`), enforce them in policies while `rms_app` still respects RLS. Explicitly document that **`rms_app` does NOT bypass RLS** (`NOBYPASSRLS`), unlike `postgres`.

### 4.3 Protection of Sensitive Data & Credentials
- **Server-Only Credentials:** `DATABASE_URL` (pointing to `rms_app`) lives exclusively in server environment variables. The React client (`client/`) receives **zero** Supabase URLs, anon keys, service-role keys, or DB strings.
- **PINs & Sessions:** Preserve `scrypt` PIN hashing (`server/src/security/pin.ts`) and SHA-256 hashed opaque session cookies (`rms_session`, `HttpOnly`, `SameSite=Lax`, `Secure` in production) + `X-Customer-Session` / `X-Reservation-Token`. Do **not** migrate staff PINs to Supabase Auth.
- **Payment Evidence (`private_evidence`):** Never store payment evidence in a public bucket or `/uploads`. Keep behind `/api/evidence/:filename` (server-side RBAC / customer-session ownership verification). If migrating off local disk to Supabase Storage later, use a **private** bucket accessed only via server-side signed fetch / proxy in `/api/evidence/:filename`.
- **Immutable Financial & Audit Tables:** Restrict `rms_app` to `SELECT, INSERT` (no `UPDATE`/`DELETE`) on `audit_logs`, `inventory_movements`, `payment_verifications`, `receipts`, `order_activity_logs`, `reservation_status_history`, and `order_request_history`.

---

## 5. Corrected Reporting & Business Timezone Strategy (RECOMMENDATIONS)

### 5.1 Core Rule
- **Storage:** Store all instant timestamps in **UTC** as PostgreSQL `TIMESTAMPTZ` (preserving ISO-8601 UTC output in JSON API responses).
- **Business Day & Filtering:** Interpret all restaurant business dates (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`, `CUSTOM`, `todayRevenue` in `settings.routes.ts`, `completedTodayCount` in `admin-orders.routes.ts`, `feedback` date filters, `order` date filter) in **`Asia/Kathmandu`** (`UTC+05:45`, no DST).
- **Reservation Scheduling:** Parse `reservation_date` (`DATE`) + `reservation_time` (`TIME`) explicitly in `Asia/Kathmandu` (never host-local `new Date(y, m-1, d, h, min)`!), storing/comparing `slot_range` in UTC `TIMESTAMPTZ` so arrival checks (`getUpcomingReservationsByTable`) work identically regardless of server OS timezone.

### 5.2 Start-Inclusive / End-Exclusive Date Boundaries (`[startUtc, endUtc)`)
For a Nepal calendar date range `[startDate, endDate]` (`YYYY-MM-DD` inclusive):
- **Start (inclusive):** `(startDate::date::timestamp AT TIME ZONE 'Asia/Kathmandu')`
  - Example: `'2026-12-07'` starts at `2026-12-06T18:15:00.000Z` (`2026-12-07 00:00:00+05:45`).
- **End (exclusive):** `((endDate::date + 1)::timestamp AT TIME ZONE 'Asia/Kathmandu')`
  - Example: `'2026-12-07'` ends strictly `< 2026-12-07T18:15:00.000Z` (`2026-12-08 00:00:00+05:45`).
- **Query Pattern (Index-Friendly):**
  ```sql
  WHERE created_at >= ($1::date::timestamp AT TIME ZONE 'Asia/Kathmandu')
    AND created_at <  (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kathmandu')
  ```
  - For daily chart grouping (`dailySeries`): `to_char(COALESCE(verified_at, created_at) AT TIME ZONE 'Asia/Kathmandu', 'YYYY-MM-DD')`.
  - Using `>=` and `<` avoids `substr(...)` or `AT TIME ZONE` on the indexed column in `WHERE`, allowing PostgreSQL B-tree indexes on `bills(created_at)`, `payments(verified_at)`, `orders(created_at)`, and `financial_adjustments(created_at)` to execute efficient range scans.
  - Also update `settings.routes.ts` (`todayRevenue`) to join `bills` and exclude `b.status = 'VOID'`, aligning it with `reports.service.ts`.

---

## 6. Offline Idempotency Design for Simultaneous Reconnects (RECOMMENDATIONS)

When multiple queued requests or two tabs/retries hit PostgreSQL simultaneously with the same `clientMutationId`, SQLite's serialized single-writer queue no longer hides race conditions.

### 6.1 Atomic Idempotency Protocol (`idempotency.service.ts` + Domain Services)
1. **Single-Transaction Entry:** Do **not** check `lookupIdempotentResponse` outside the transaction and write `recordIdempotentMutation` after `COMMIT`! Both the idempotency lookup/claim and the domain mutation must run inside the **same** PostgreSQL transaction.
2. **Reservation / Claim Pattern in `offline_sync_records`:**
   - At the start of any mutation carrying `clientMutationId`:
     ```sql
     INSERT INTO rms.offline_sync_records (
       id, client_device_id, client_mutation_id, entity_type, entity_id,
       operation, payload_json, status, http_status, response_json, actor_key,
       created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PROCESSING', 202, '{}', $8, now(), now())
     ON CONFLICT (client_mutation_id) DO NOTHING
     RETURNING id;
     ```
     *(Requires expanding `offline_sync_records.status` CHECK constraint to include `'PROCESSING'` temporarily inside uncommitted TX, or using `INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE` on existing row.)*
   - **If `INSERT` inserted 1 row (`RETURNING id` present):** This transaction owns the `clientMutationId`. Execute the domain mutation (`orders`, `payments`, `inventory_movements`, `kitchen`, `waiter`), then `UPDATE rms.offline_sync_records SET status = 'APPLIED', entity_id = $actualEntityId, http_status = $status, response_json = $body, server_version = $ver, updated_at = now() WHERE client_mutation_id = $mutId` inside the **same** transaction before `COMMIT`.
   - **If `INSERT` conflicted (`0` rows returned):** A prior or simultaneous transaction already exists for `clientMutationId`! Immediately run:
     ```sql
     SELECT status, http_status, response_json, actor_key
     FROM rms.offline_sync_records
     WHERE client_mutation_id = $1
     FOR UPDATE;
     ```
     Because `FOR UPDATE` blocks until the first simultaneous in-flight transaction commits or rolls back:
     - If Tx 1 **commits** `'APPLIED'`, Tx 2 unblocks, reads `status = 'APPLIED'`, checks `actor_key !== actorKey` (returning `409 DUPLICATE_CONFLICT` if mismatched), and otherwise returns the exact cached `{ ...response_json, duplicate: true }` with zero second business effect!
     - If Tx 1 **rolled back** (e.g., transient error), its uncommitted `PROCESSING` row disappears on rollback, and Tx 2 can cleanly insert/process (or retry).
     - If Tx 1 committed `'CONFLICT'` (e.g., `409 VERSION_MISMATCH` recorded via separate autonomous/post-rollback insert), Tx 2 sees `'CONFLICT'` and returns the cached `409` conflict detail without re-executing.
3. **Domain-Table `23505` Defense:**
   - Keep `UNIQUE` constraints on `client_mutation_id` across `orders`, `bills`, `payments`, `reservations`, `inventory_movements`, and `order_requests`.
   - Catch PostgreSQL error code `'23505'` on those unique constraints as a secondary safety net, rolling back and returning the authoritative existing record (`duplicate: true`) if same actor or `409 DUPLICATE_CONFLICT` if different actor.
4. **Cross-Actor Duplicate Protection:**
   - Enforce `actor_key` matching (`staff:<staffId>` or `customer:<sessionId>`) across **all** idempotent endpoints (`orders`, `kitchen`, `waiter`, `inventory_movements`, `bills`, `payments`, `order_requests`), returning `409 DUPLICATE_CONFLICT` on mismatch.
5. **Conflict Persistence Outside Domain Rollback:**
   - When a domain check fails with `409` (`MENU_PRICE_CHANGED`, `MENU_ITEM_UNAVAILABLE`, `VERSION_MISMATCH`, `TABLE_CONFLICT`, `INVENTORY_CONFLICT`), `ROLLBACK` the domain transaction first, then persist `status = 'CONFLICT'` in `offline_sync_records` in a short follow-up transaction (handling `ON CONFLICT (client_mutation_id) DO UPDATE` safely if the row didn't commit during rollback).
6. **Disconnected Devices Clarification:**
   - Disconnected devices **never** synchronize directly with one another peer-to-peer while offline; every queued action reconciles sequentially/idempotently against the authoritative PostgreSQL database on reconnect.

---

## 7. Updated Phased Migration Sequence (RECOMMENDATIONS)

1. **Pre-Migration Verification (Live Supabase `jaaekqbtaogejedyzyje`):** Confirm region, Supavisor Session vs Transaction pooler endpoint, IPv4 availability, plan connection limits, PITR status, and whether `server/data/restaurant.db` holds production data.
2. **PostgreSQL Schema Authoring (`rms` schema):** Write consolidated DDL covering all **39** verified tables + `daily_sequences`, `TIMESTAMPTZ`, `NUMERIC`, `BOOLEAN`, `JSONB`, `UUID`/`TEXT` ID rules, `ex_res_table_no_overlap` GiST constraint, `idx_bill_orders_active_order`, `rms_app` (`NOBYPASSRLS`) role, and RLS default-deny policies.
3. **Database Abstraction Layer (`DbPool` / `TxClient`):** Introduce async query & `withTransaction` adapter with `40001`/`40P01` retry wrapper and Express 4 `asyncHandler`.
4. **Incremental Service & Route Conversion:** Convert all 23 server DB files (and 34 `BEGIN IMMEDIATE` blocks + `/priority` lock) to async PostgreSQL queries with global lock ordering, `Asia/Kathmandu` `[startUtc, endUtc)` boundaries, and single-TX idempotency.
5. **Dual-Check Data Migration Script (Dry Run First):** Stop writes → `PRAGMA wal_checkpoint(TRUNCATE)` → immutable SQLite backup → validate all UUIDs & FKs → migrate into `rms.*` in topological order → verify exact row counts, financial sums (minor units), and active `low_stock_alerts` / `orders` / `bills` parity.
6. **Concurrency, Offline & Regression Test Suite:** Run all 9 existing server test suites (30 tests) + new Postgres parallel lock-contention tests (reservations, double-billing, simultaneous `clientMutationId`, Nepal midnight boundary reports) + client suite (22 tests).
7. **Rollback Rehearsal & Cutover:** Test restoration from SQLite snapshot and `pg_dump` before production cutover; execute short maintenance cutover and verify `/api/health`, login, QR ordering, kitchen, waiter, billing, and sync drawer end-to-end.

---

## 8. Remaining Unresolved Questions (UNVERIFIED ASSUMPTIONS)

1. **Live Supabase Project (`jaaekqbtaogejedyzyje`) Specs:** Exact region, Postgres major version, Supavisor pooler host/port (`5432` vs `6543`), max client connections, and whether `btree_gist` extension is permitted/enabled.
2. **Hosting & Media Storage Topology:** Whether the Node server will remain on a persistent restaurant LAN/VPS (preserving local `uploads/` and `private_evidence/`) or move to cloud containers (requiring Supabase Storage migration for public menu photos + private payment evidence proxy).
3. **Reservation Slot Buffer Retroactivity:** Whether changing `reservation_slot_buffer_minutes` in `restaurant_settings` should leave previously approved `reservation_table_assignments.slot_range` untouched or require re-checking existing bookings.
4. **Live `server/data/restaurant.db` Contents:** Whether the existing `844 KB` WAL file holds test/dev fixtures or live restaurant records that must be preserved during cutover.
5. **Customer/Staff Offline Session Expiry Policy:** Confirm whether `SESSION_TTL_HOURS` (default `24h`) is sufficient when a staff terminal is offline for extended outages before reconnecting and replaying queued mutations.
