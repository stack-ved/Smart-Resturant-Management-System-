# RMS — PostgreSQL Security, Roles & RLS Permission Matrix (Corrected)

- **Target Project:** `jaaekqbtaogejedyzyje` (`PostgreSQL 17.12`, schema `rms`)
- **Migration Role:** `postgres` (`rolbypassrls = true` — migrations & admin tasks only; never runtime)
- **Runtime Application Role:** `rms_app` (`LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`)
- **Public / PostgREST Roles (`PUBLIC`, `anon`, `authenticated`, `service_role`):** **ZERO access**

---

## 1. Confirmed Schema, Role & Trigger Hardening Controls

1. **Private Schema Isolation (`rms`) — Verified Completed Configuration:**
   - `rms` is excluded from Supabase Data API *Exposed schemas* and automatic table exposure is disabled.
   - `public.rls_auto_enable()` `EXECUTE` has already been revoked from `PUBLIC`, `anon`, `authenticated`, and `service_role`.
   - `001_initial_pg_schema.sql` revokes all privileges on `rms` and future default objects from `PUBLIC`, `anon`, `authenticated`, and `service_role`, and explicitly runs `ENABLE ROW LEVEL SECURITY` on all 40 tables.
2. **Runtime Role Provisioning & Alteration (`rms_app`):**
   - Stage 1 created `rms_app` as `NOLOGIN`, `INHERIT`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`. Because Supabase's `postgres` role is `NOSUPERUSER` (`CREATEROLE` only) and PostgreSQL 17 `AlterRole()` rejects `ALTER ROLE ... NOSUPERUSER` or `NOBYPASSRLS` without `SUPERUSER`, `001_initial_pg_schema.sql` alters **only** `LOGIN` and `NOINHERIT` (`ALTER ROLE rms_app WITH LOGIN NOINHERIT;`) inside a verification `DO` block that asserts all 6 mandatory flags (`rolcanlogin = true, rolinherit = false, rolsuper = false, rolcreatedb = false, rolcreaterole = false, rolbypassrls = false`) and zero role memberships (`pg_auth_members`) atomically—failing the entire transaction if any invariant fails.
   - **Direct `rms_app` Login vs `SET ROLE rms_app`:** Express connects directly as `rms_app.jaaekqbtaogejedyzyje` (`NOBYPASSRLS`) via Supavisor Session Mode so `session_user = current_user = 'rms_app'`. Connecting as `postgres` + `SET ROLE rms_app` is rejected as an equivalent security architecture because `session_user` remains `postgres` (`rolbypassrls = true`), enabling `RESET ROLE` / `DISCARD ALL` privilege escalation if application SQL were compromised.
   - Operator sets a strong password out-of-band before runtime connection; zero passwords or secrets are stored in repository SQL.
   - `002_verify_stage_2_schema.sql` enforces `16` read-only checks (including `08_rms_app_role_attributes` and `16_rms_app_membership_and_admin_restrictions`).
3. **Trigger Security (`SECURITY DEFINER`, Zero App Execution Grants):**
   - `rms.protect_system_roles()`, `rms.protect_system_role_permissions()`, `rms.sync_bill_order_active_flag()`, `rms.enforce_financial_adjustment_lifecycle()`, `rms.enforce_reservation_override_authority()`, and `rms.prevent_daily_sequence_regression()` are owned by `postgres`, run with `SECURITY DEFINER SET search_path = pg_catalog, rms`, and have `EXECUTE` **revoked** from `PUBLIC`, `anon`, `authenticated`, `service_role`, and `rms_app` (DML triggers do not require caller `EXECUTE` privilege).
   - **Express Actor Authentication Requirement:** Because `enforce_reservation_override_authority()` validates `assigned_by_staff_id` against `rms.staff`, Express MUST authenticate the real acting staff user (`HttpOnly` `rms_session`), enforce `OWNER`/`ADMIN` RBAC checks, and supply only the authenticated actor's `staff.id` into `assigned_by_staff_id`.
4. **No Supabase Auth / Browser DB Access:**
   - All staff PINs (`scrypt`), session hashes, QR secrets, and `/api/evidence/:filename` (backed by private bucket `rms-private`) remain strictly mediated by Express RBAC/session checks.

---

## 2. Privilege Tier Summary (40 Tables Partitioned Cleanly)

| Tier | Count | `rms_app` Privilege & RLS Posture | Tables |
|---|---:|---|---|
| **Tier 1: Full CRUD** | **8** | `SELECT, INSERT, UPDATE, DELETE` (`FOR ALL`) | `staff_sessions`, `table_qr_tokens`, `food_categories`, `menu_items`, `menu_item_sizes`, `menu_item_addons`, `order_items`, `notifications` |
| **Tier 2: Operational (No `DELETE`)** | **19** | `SELECT, INSERT, UPDATE` (`DELETE` revoked) | `staff`, `restaurant_settings`, `restaurant_tables`, `table_merges`, `customer_sessions`, `orders`, `chef_assignments`, `order_requests`, `bills`, `discounts`, `payment_configs`, `payments`, `reservations`, `reservation_table_assignments`, `ingredients`, `low_stock_alerts`, `customer_reviews`, `menu_item_ratings`, `offline_sync_records` |
| **Tier 3: Protected System RBAC** | **2** | `roles`: `SELECT, INSERT, UPDATE (description)`; `role_permissions`: **`SELECT` only** | `roles` (`trg_roles_protect_system`), `role_permissions` (`trg_role_permissions_protect_system`; `postgres` owns writes) |
| **Tier 4: Trigger-Protected Link (No `UPDATE`/`DELETE`)** | **1** | `SELECT` + **`INSERT (bill_id, order_id)` only** (`UPDATE` & `DELETE` revoked) | `bill_orders` (`is_active_bill` non-writable; historical bill-order links preserved) |
| **Tier 5: Column- & Lifecycle-Restricted Ledgers** | **2** | `SELECT, INSERT` + **column-level `UPDATE`** (`DELETE` revoked) | `financial_adjustments` (`INSERT` only `PENDING` w/ unset settlement fields; `UPDATE (status, settled_by_staff_id, settled_at, note)` `PENDING → SETTLED/CLOSED` + `trg_fin_adj_lifecycle`), `daily_sequences` (`INSERT` only `last_val = 1`; `UPDATE (last_val, updated_at)` + `trg_daily_sequences_monotonic`) |
| **Tier 6: Strictly Immutable History** | **7** | **`SELECT, INSERT` only** (`UPDATE`/`DELETE` revoked; parent FKs `ON DELETE RESTRICT`) | `audit_logs`, `order_activity_logs`, `payment_verifications`, `receipts`, `inventory_movements`, `reservation_status_history`, `order_request_history` |
| **Tier 7: Migration Metadata** | **1** | **`SELECT` only** (`postgres` owns writes) | `schema_migrations` |
| **Total** | **40** | All 40 RLS enabled; zero `PUBLIC`/`anon`/`authenticated`/`service_role` access | Matches `001_initial_pg_schema.sql` 1:1 |

---

## 3. Complete 40-Table Security, Grants & RLS Matrix

| # | `rms.*` Table | RLS Enabled | `PUBLIC` / `anon` / `authenticated` / `service_role` | `rms_app` Grants | `rms_app` RLS Policies | Key Safeguard |
|---|---|---|---|---|---|---|
| 1 | `rms.schema_migrations` | YES | NONE | `SELECT` | `rms_app_read_migrations` (`FOR SELECT`) | Non-app metadata; `postgres`-managed. |
| 2 | `rms.roles` | YES | NONE | **`SELECT, INSERT, UPDATE (description)`** | `select, insert, update` | Fixed roles (`OWNER`, `ADMIN`, `CHEF`, `WAITER`); `DELETE` revoked + `trg_roles_protect_system` blocks renaming & deletion. |
| 3 | `rms.role_permissions` | YES | NONE | **`SELECT`** | `select` | `INSERT`/`UPDATE`/`DELETE` revoked from `rms_app` (`rms_app_insert` removed) + `trg_role_permissions_protect_system`; `postgres` imports the 70 permissions. |
| 4 | `rms.staff` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | No hard `DELETE`; soft-disable `is_active = false`. |
| 5 | `rms.staff_sessions` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Hashed opaque session tokens. |
| 6 | `rms.restaurant_settings` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Singleton `'default'` config. |
| 7 | `rms.restaurant_tables` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Soft-disable `is_active = false`. |
| 8 | `rms.table_qr_tokens` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | HMAC QR secrets. |
| 9 | `rms.table_merges` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Closed via `unmerged_at`. |
| 10 | `rms.food_categories` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Deletable only if no items (`ON DELETE RESTRICT`). |
| 11 | `rms.menu_items` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Deletable only if unreferenced (`ON DELETE RESTRICT`). |
| 12 | `rms.menu_item_sizes` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Replaced on item edit (`PUT`). |
| 13 | `rms.menu_item_addons` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Replaced on item edit (`PUT`). |
| 14 | `rms.customer_sessions` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Closed via `closed_at`. |
| 15 | `rms.orders` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | No `DELETE`; cancel/reject via `status`. |
| 16 | `rms.order_items` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Modified only during approved `MODIFY` on `NEW` order. |
| 17 | `rms.chef_assignments` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Closed via `unassigned_at`; `orders` FK `RESTRICT`. |
| 18 | `rms.order_requests` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | `orders` FK `RESTRICT`; no `DELETE`. |
| 19 | `rms.order_request_history` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** + `ON DELETE RESTRICT` on `request_id`/`order_id`. |
| 20 | `rms.order_activity_logs` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** + `ON DELETE RESTRICT` on `order_id`. |
| 21 | `rms.bills` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | `VOID` terminal trigger + no `DELETE`. |
| 22 | `rms.bill_orders` | YES | NONE | **`SELECT, INSERT (bill_id, order_id)`** | `select, insert` | `is_active_bill` trigger-owned; `UPDATE` & `DELETE` revoked; historical links preserved. |
| 23 | `rms.discounts` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | `bills` FK `RESTRICT`; no `DELETE`. |
| 24 | `rms.payment_configs` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | 4 fixed payment methods. |
| 25 | `rms.payments` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Evidence via `/api/evidence/:filename` (`rms-private`). |
| 26 | `rms.payment_verifications` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** + `ON DELETE RESTRICT` on `payment_id`. |
| 27 | `rms.receipts` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** + `ON DELETE RESTRICT` on `bill_id`/`payment_id`. |
| 28 | `rms.financial_adjustments` | YES | NONE | **`SELECT, INSERT, UPDATE (status, settled_by_staff_id, settled_at, note)`** | `select`, `insert` (`status='PENDING' AND settled_by_staff_id IS NULL AND settled_at IS NULL`), `update` (`USING status='PENDING'`, `WITH CHECK status IN ('SETTLED','CLOSED') AND settled_by_staff_id IS NOT NULL AND settled_at IS NOT NULL`) | Strict `PENDING → SETTLED/CLOSED` lifecycle; settled/closed rows immutable; no `DELETE`. |
| 29 | `rms.reservations` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | No `DELETE`; cancel/reject via `status`. |
| 30 | `rms.reservation_status_history` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** + `ON DELETE RESTRICT` on `reservation_id`. |
| 31 | `rms.reservation_table_assignments` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | GiST exclusion + `slot_range` `[)` finite non-empty CHECK + override reason CHECK + `OWNER`/`ADMIN` trigger guard. |
| 32 | `rms.ingredients` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Soft-disable `is_active = false`; no `DELETE`. |
| 33 | `rms.inventory_movements` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** + `ON DELETE RESTRICT` on `ingredient_id`. |
| 34 | `rms.low_stock_alerts` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Resolved via `status = 'RESOLVED'`. |
| 35 | `rms.customer_reviews` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Moderated via `status = 'HIDDEN'`; `orders` FK `RESTRICT`. |
| 36 | `rms.menu_item_ratings` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | Per-dish review ratings. |
| 37 | `rms.notifications` | YES | NONE | `SELECT, INSERT, UPDATE, DELETE` | `rms_app_rw` (`FOR ALL`) | Scoped notifications + `dedup_key`. |
| 38 | `rms.audit_logs` | YES | NONE | **`SELECT, INSERT`** | `select, insert` | **Immutable** audit log. |
| 39 | `rms.offline_sync_records` | YES | NONE | `SELECT, INSERT, UPDATE` | `select, insert, update` | `DELETE` revoked; conflict resolution via `resolved_*`. |
| 40 | `rms.daily_sequences` | YES | NONE | **`SELECT, INSERT, UPDATE (last_val, updated_at)`** | `select`, `insert` (`last_val = 1`), `update` | `last_val = 1` enforced on initial `INSERT`; `(prefix, biz_date)` immutable; `trg_daily_sequences_monotonic` prevents decrease; `DELETE` revoked. |
