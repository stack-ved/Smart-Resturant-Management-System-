# RMS — Table-by-Table SQLite-to-PostgreSQL Mapping (`001`–`008` + `daily_sequences`)

- **Source:** SQLite migrations `server/src/db/migrations/001`–`008` (**39 tables** total: `38` existing application tables + `schema_migrations`)
- **Target:** PostgreSQL 17.12 schema `rms` in `server/src/db/migrations_pg/001_initial_pg_schema.sql` (**40 tables** total: **`39` application tables** [`38` existing + `1` new `daily_sequences`] + **`1` `schema_migrations` metadata table**)

---

## 1. Confirmed Bootstrap Data Preservation Strategy (`server/data/restaurant.db`)

Current SQLite runtime data consists exclusively of `001`–`008` schema migrations (`8` rows) and bootstrap seed records (`0` operational rows across all `33` transactional/operational tables). Per owner decision, **existing bootstrap data must be preserved verbatim** (never generating a new Owner account or resetting the existing PIN hash):

| Import Order | SQLite Table → PG Table | Rows | Exact Columns / Invariants Preserved |
|---|---|---:|---|
| 1 | `roles` → `rms.roles` | `4` | `name`, `description` |
| 2 | `role_permissions` → `rms.role_permissions` | `70` | `role_name`, `permission` |
| 3 | `staff` → `rms.staff` | `1` | Original `id` (`UUID`), `username`, `full_name`, `role`, existing `scrypt` `pin_hash` (never printed/logged), `is_primary_owner` (`1→true`), `is_active` (`1→true`), `preferred_language`, `created_at`, `updated_at` |
| 4 | `restaurant_settings` → `rms.restaurant_settings` | `1` | `'default'` ID and all 16 original settings columns (`0/1 → boolean`, ISO `→ TIMESTAMPTZ`, numeric rates) |
| 5 | `payment_configs` → `rms.payment_configs` | `4` | `method` (`ESEWA`, `KHALTI`, `CASH`, `BANK_TRANSFER`), `is_enabled` (`1→true`), all display/account/instruction fields, `updated_at` |

- **Execution Protocol (Future Cutover Stage):** Stop any Node/SQLite writer → run `PRAGMA wal_checkpoint(TRUNCATE);` cleanly on local SQLite (flushing all `205` pending WAL frames) → export/read in a single transaction as `postgres` → verify `staff.id` UUID validity → `INSERT ...` in strict order `1 → 5` inside `BEGIN ... COMMIT` → verify exact row counts (`4, 70, 1, 1, 4`) and non-secret integrity checks before enabling `rms_app`.

---

## 2. Global Data-Type Conversion Rules

| SQLite Type / Convention | PostgreSQL Target Type | JS/TS Adapter Normalization (`pg`) |
|---|---|---|
| `TEXT` UUID primary/foreign keys (34 entity tables) | `UUID` (`DEFAULT gen_random_uuid()`) | Lowercase UUID string; pre-import regex check `^[0-9a-fA-F-]{36}$`. |
| `TEXT` 5 special key/code/polymorphic identifier groups | `TEXT` | Preserved verbatim (`'OWNER'`, `'default'`, `'ESEWA'`, `'tbl_...'`, `'ORD-...'`, `'offline-blocked'`). |
| `INTEGER CHECK (x IN (0,1))` booleans | `BOOLEAN` (`true`/`false`) | `Boolean(row.col)` in mappers. |
| `TEXT` ISO-8601 instant timestamps | `TIMESTAMPTZ` (UTC) | `pg` returns JS `Date` → `.toISOString()`. |
| `TEXT` reservation date & time (`YYYY-MM-DD`, `HH:MM`) | `DATE` & `TIME` + `slot_range TSTZRANGE` | Custom `pg` OID `1082` parser returns `'YYYY-MM-DD'` string directly; `slot_range` computed in `Asia/Kathmandu` (`+05:45`). |
| `REAL` monetary values & tax percentages | `NUMERIC(12, 2)` (money) / `NUMERIC(5, 2)` (rates) | `pg` returns `string` → parse decimal string into integer minor units cleanly (no raw float math). |
| `REAL` ingredient stock quantities | `NUMERIC(14, 3)` | `roundQty(Number(row.col))` matching 3-decimal precision. |
| `TEXT` JSON payloads & arrays | `JSONB` | `pg` auto-parses `JSONB` → mappers use `typeof v === 'string' ? JSON.parse(v) : (v ?? fallback)`. |

---

## 3. Complete Table-by-Table Mapping (All 40 Tables)

| # | SQLite Table (Migrations) | PostgreSQL Table (`rms.*`) | PK Type | Key Type, FK & Constraint Transformations |
|---|---|---|---|---|
| 1 | `schema_migrations` (`001`) | `rms.schema_migrations` | `TEXT` | `applied_at TEXT` → `TIMESTAMPTZ`. **Migration metadata (non-application table).** |
| 2 | `roles` (`001`) | `rms.roles` | `TEXT` | Preserved `CHECK (name IN ('OWNER','ADMIN','CHEF','WAITER'))`; added `trg_roles_protect_system` preventing renaming or deletion of the 4 system roles (`DELETE` & `name` updates revoked from `rms_app`). |
| 3 | `role_permissions` (`001`) | `rms.role_permissions` | `(TEXT, TEXT)` | Composite PK + `ON DELETE CASCADE` from `roles(name)`; `rms_app` granted **`SELECT` only** (`INSERT`/`UPDATE`/`DELETE` revoked); `trg_role_permissions_protect_system` guards existing 70 permission rows; `postgres` imports all 70 records. |
| 4 | `staff` (`001`) | `rms.staff` | `UUID` | Booleans → `BOOLEAN`; timestamps → `TIMESTAMPTZ`; `idx_staff_single_primary_owner WHERE is_primary_owner = true`. |
| 5 | `staff_sessions` (`001`) | `rms.staff_sessions` | `UUID` | `staff_id`, `active_chef_id` → `UUID`; timestamps → `TIMESTAMPTZ`. |
| 6 | `restaurant_settings` (`001, 006, 008`) | `rms.restaurant_settings` | `TEXT` (`'default'`) | Rates → `NUMERIC(5,2)`; `service_charge_enabled` → `BOOLEAN`; includes `006` reservation duration/buffer & `008` `menu_version`. |
| 7 | `restaurant_tables` (`001`) | `rms.restaurant_tables` | `UUID` | `merged_into_table_id`, `assigned_waiter_id` → `UUID`; `is_active` → `BOOLEAN`; timestamps → `TIMESTAMPTZ`. |
| 8 | `table_qr_tokens` (`001`) | `rms.table_qr_tokens` | `UUID` | `table_id` → `UUID UNIQUE`; `qr_token` & `qr_token_hash` remain `TEXT UNIQUE`; timestamps → `TIMESTAMPTZ`. |
| 9 | `table_merges` (`001`) | `rms.table_merges` | `UUID` | `parent_table_id`, `child_table_id`, `merged_by_staff_id` → `UUID`; added `idx_table_merges_active`. |
| 10 | `food_categories` (`001, 002`) | `rms.food_categories` | `UUID` | Includes `002` `image_url`; `is_active` → `BOOLEAN`; timestamps → `TIMESTAMPTZ`. |
| 11 | `menu_items` (`001, 002`) | `rms.menu_items` | `UUID` | `category_id` → `UUID`; `base_price` → `NUMERIC(12,2)`; booleans → `BOOLEAN`; `allowed_spice_levels` → `JSONB`. |
| 12 | `menu_item_sizes` (`001`) | `rms.menu_item_sizes` | `UUID` | `menu_item_id` → `UUID`; `price_delta` → `NUMERIC(12,2)`; `is_default` → `BOOLEAN`. |
| 13 | `menu_item_addons` (`001, 002`) | `rms.menu_item_addons` | `UUID` | Includes `002` `group_name_en`/`ne`; `price` → `NUMERIC(12,2)`; `is_available` → `BOOLEAN`. |
| 14 | `customer_sessions` (`001`) | `rms.customer_sessions` | `UUID` | `table_id` → `UUID`; timestamps → `TIMESTAMPTZ`. |
| 15 | `orders` (`001, 003`) | `rms.orders` | `UUID` | `client_mutation_id`, `table_id`, `customer_session_id`, 4 staff FK cols (`001`+`003`) → `UUID`; money → `NUMERIC(12,2)`; 7 timestamps → `TIMESTAMPTZ`; `order_number` stays `TEXT UNIQUE`. |
| 16 | `order_items` (`001`) | `rms.order_items` | `UUID` | `order_id`, `menu_item_id` → `UUID`; `addons_json` → `JSONB`; money → `NUMERIC(12,2)`. |
| 17 | `chef_assignments` (`001`) | `rms.chef_assignments` | `UUID` | `order_id` changed `CASCADE → RESTRICT` (historical log preservation); staff cols → `UUID`. |
| 18 | `order_requests` (`001, 007`) | `rms.order_requests` | `UUID` | `order_id` changed `CASCADE → RESTRICT`; `financial_adjustment_id` → nullable `UUID` (verified no FK in SQLite `007`); 3 snapshots → `JSONB`; 3 `007` partial unique indexes preserved. |
| 19 | `order_request_history` (`007`) | `rms.order_request_history` | `UUID` | **Immutable:** `request_id` & `order_id` changed `CASCADE → RESTRICT`; `snapshot_json` → `JSONB`; `created_at` → `TIMESTAMPTZ`. |
| 20 | `order_activity_logs` (`001`) | `rms.order_activity_logs` | `UUID` | **Immutable:** `order_id` changed `CASCADE → RESTRICT`; `actor_id` stays **`TEXT`**; `details_json` → `JSONB`. |
| 21 | `bills` (`001`) | `rms.bills` | `UUID` | UUID FKs; money → `NUMERIC(12,2)`, rates → `NUMERIC(5,2)`; added `idx_bills_created_at` & `trg_bills_prevent_unvoid` + `trg_bills_sync_active_orders`. |
| 22 | `bill_orders` (`001`) | `rms.bill_orders` | `(UUID, UUID)` | `bill_id` changed `CASCADE → RESTRICT`; added `is_active_bill BOOLEAN` maintained by `SECURITY DEFINER` trigger + partial unique `idx_bill_orders_active_order`; `UPDATE` & `DELETE` revoked from `rms_app` to preserve historical links. |
| 23 | `discounts` (`001, 004`) | `rms.discounts` | `UUID` | `bill_id` changed `CASCADE → RESTRICT`; money → `NUMERIC(12,2)`; `valid_until` (`004`) & `created_at` → `TIMESTAMPTZ`. |
| 24 | `payment_configs` (`001`) | `rms.payment_configs` | `TEXT` (`method`) | `is_enabled` → `BOOLEAN`; `updated_at` → `TIMESTAMPTZ`. |
| 25 | `payments` (`001, 005`) | `rms.payments` | `UUID` | Includes `005` `submitted_by_customer_session_id`; `amount` → `NUMERIC(12,2)`; added `idx_payments_verified_at` & `idx_payments_noncash_ref_active`. |
| 26 | `payment_verifications` (`001`) | `rms.payment_verifications` | `UUID` | **Immutable:** `payment_id` changed `CASCADE → RESTRICT`; `created_at` → `TIMESTAMPTZ`. |
| 27 | `receipts` (`001`) | `rms.receipts` | `UUID` | **Immutable:** `bill_id` `RESTRICT`, `payment_id` tightened `SET NULL → RESTRICT`; `snapshot_json` → `JSONB`. |
| 28 | `financial_adjustments` (`007`) | `rms.financial_adjustments` | `UUID` | Money cols → `NUMERIC(12,2)`; `adjustment_number` stays `TEXT UNIQUE`; `chk_fin_adj_lifecycle_fields` + RLS restrict `INSERT` to `PENDING` (unset settlement cols) & `UPDATE (status, settled_by_staff_id, settled_at, note)` to `PENDING → SETTLED/CLOSED` only. |
| 29 | `reservations` (`001, 006`) | `rms.reservations` | `UUID` | `reservation_date` → `DATE`, `reservation_time` → `TIME`; partial unique indexes on `client_mutation_id` & `public_access_token_hash`. |
| 30 | `reservation_status_history` (`006`) | `rms.reservation_status_history` | `UUID` | **Immutable:** `reservation_id` changed `CASCADE → RESTRICT`; `created_at` → `TIMESTAMPTZ`. |
| 31 | `reservation_table_assignments` (`006`) | `rms.reservation_table_assignments` | `UUID` | `reservation_id` `CASCADE → RESTRICT`, `assigned_by_staff_id` `SET NULL → RESTRICT`; added `slot_range TSTZRANGE`, `chk_res_assign_slot_range_valid` (`[)` finite non-empty), `chk_res_assign_override_reason`, `ex_res_table_no_overlap` (`btree_gist`), and `trg_res_assign_override_guard`. |
| 32 | `ingredients` (`001, 007`) | `rms.ingredients` | `UUID` | Includes `007` `notes`, `updated_by_staff_id`; quantities → `NUMERIC(14,3)`; `is_active` → `BOOLEAN`. |
| 33 | `inventory_movements` (`001, 007`) | `rms.inventory_movements` | `UUID` | **Immutable:** `ingredient_id` changed `CASCADE → RESTRICT`; quantities → `NUMERIC(14,3)`; partial unique `idx_inv_move_mutation`. |
| 34 | `low_stock_alerts` (`007`) | `rms.low_stock_alerts` | `UUID` | Quantities → `NUMERIC(14,3)`; preserves `idx_low_stock_active_unique`. |
| 35 | `customer_reviews` (`001, 006`) | `rms.customer_reviews` | `UUID` | `order_id` tightened `CASCADE → RESTRICT`; preserves `006` moderation `status` & `updated_at`. |
| 36 | `menu_item_ratings` (`001, 006`) | `rms.menu_item_ratings` | `UUID` | `menu_item_id` tightened `CASCADE → RESTRICT`; preserves `idx_menu_item_ratings_unique_item`. |
| 37 | `notifications` (`001, 007`) | `rms.notifications` | `UUID` | **`entity_id` & `dedup_key` stay `TEXT`**; `payload_json` → `JSONB`; `is_read` → `BOOLEAN`; preserves `007` indexes. |
| 38 | `audit_logs` (`001`) | `rms.audit_logs` | `UUID` | **Immutable:** **`entity_id` stays `TEXT`**; `details_json` → `JSONB`; `created_at` → `TIMESTAMPTZ`. |
| 39 | `offline_sync_records` (`001, 008`) | `rms.offline_sync_records` | `UUID` | `client_mutation_id` → `UUID UNIQUE`; **`entity_id`, `actor_key`, `client_device_id` stay `TEXT`**; JSON → `JSONB`; `status` stays `('APPLIED','CONFLICT','REJECTED')` under advisory-lock + savepoint protocol. |
| 40 | *(New PG table)* | `rms.daily_sequences` | `(TEXT, DATE)` | Atomic counter per `(prefix, biz_date)` (`Asia/Kathmandu`); `INSERT` enforces `last_val = 1`; `UPDATE` restricted to `(last_val, updated_at)` + `trg_daily_sequences_monotonic` (`BEFORE INSERT OR UPDATE`) enforces `last_val = 1` on insert, immutable `(prefix, biz_date)`, and non-decreasing `last_val`. |
