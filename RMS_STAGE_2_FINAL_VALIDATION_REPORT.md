# RMS — Stage 2 Final PostgreSQL Schema Validation Report

- **Project:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Target Database:** Supabase PostgreSQL `17.12` (`resturant`, ref `jaaekqbtaogejedyzyje`, schema `rms`)
- **Validation Date:** 2026-12-10
- **Scope:** Stage 2 Final Schema Corrections & Validation Only (**Zero SQL Executed Against Supabase; Zero Application Source Edits; SQLite/WAL Untouched**)

---

## 1. Executive Summary & Approval Status

- **Stage 2 Approval Status:** **PENDING HUMAN REVIEW & APPROVAL** *(Stage 2 is NOT approved merely by file generation; DDL remains unexecuted).*
- **PostgreSQL 17 Runtime Testing Performed?** **NO — NOT TESTED.** Local `docker`, `psql`, `postgres`, and `pg_ctl` binaries are not installed on this workstation, and connecting to or executing SQL against the live Supabase project (`jaaekqbtaogejedyzyje`) is strictly prohibited.
- **Static Schema & Parity Status:** **PASSED** across all 40 tables, 71 foreign keys, 43 indexes, 76 `CHECK` constraints, 1 GiST exclusion constraint, 6 `SECURITY DEFINER` trigger functions, 8 triggers, 40/40 RLS enablements, 92 `rms_app` RLS policies, and 1:1 column parity with SQLite migrations `001`–`008`.

---

## 2. What Was Corrected

### A. System Roles & Permissions Protection (`001_initial_pg_schema.sql` §4.1, §6.2b)
- **Removed `INSERT` privilege for `rms_app` on `rms.role_permissions`:** Changed to `GRANT SELECT ON TABLE rms.role_permissions TO rms_app;` only (`INSERT`, `UPDATE`, and `DELETE` all revoked).
- **Removed `INSERT` RLS policy on `rms.role_permissions`:** Dropped `rms_app_insert`, retaining only `rms_app_select FOR SELECT TO rms_app USING (true)`.
- **Preserved `postgres` import & runtime protection:** `postgres` (table owner, `rolbypassrls = true`) can import all 70 existing permissions verbatim; `trg_role_permissions_protect_system` (`BEFORE UPDATE OR DELETE`, `SECURITY DEFINER`) prevents accidental alteration/deletion of system-role permissions.
- **Protected all 4 fixed system roles (`OWNER`, `ADMIN`, `CHEF`, `WAITER`):** `rms.roles` restricts `rms_app` to `SELECT, INSERT, UPDATE (description)` (`DELETE` and `name` updates revoked), and `trg_roles_protect_system` (`BEFORE UPDATE OR DELETE`, `SECURITY DEFINER`) blocks renaming or deleting the four roles while permitting legitimate `description` updates.

### B. Daily Sequences Protection (`001_initial_pg_schema.sql` §4.9, §6.4b)
- **Enforced `last_val = 1` on initial `INSERT`:**
  - Updated `rms_app_insert` policy on `rms.daily_sequences` to `WITH CHECK (last_val = 1)`.
  - Expanded `trg_daily_sequences_monotonic` (`rms.prevent_daily_sequence_regression()`) to fire **`BEFORE INSERT OR UPDATE`**, raising `check_violation` if `NEW.last_val <> 1` on `INSERT`.
- **Prevented `last_val` regression & identity mutation on `UPDATE`:** Trigger blocks changes to `(prefix, biz_date)` and raises `check_violation` whenever `NEW.last_val < OLD.last_val`.
- **Column-limited `UPDATE` & atomic allocation:** `rms_app` receives `GRANT SELECT, INSERT` + `GRANT UPDATE (last_val, updated_at)` (`DELETE` revoked); atomic `INSERT ... ON CONFLICT (prefix, biz_date) DO UPDATE SET last_val = rms.daily_sequences.last_val + 1, updated_at = now() RETURNING ...` satisfies both `INSERT` (`last_val = 1`), `UPDATE` (`last_val >= OLD.last_val`), and `SELECT` (`RETURNING`), serializing concurrent callers via PostgreSQL's row lock on `(prefix, biz_date)`.

### C. Bill-Order Integrity Verification (`001_initial_pg_schema.sql` §4.5, §6.3)
- Confirmed `rms_app` has ONLY `GRANT SELECT` and `GRANT INSERT (bill_id, order_id)` on `rms.bill_orders` (`UPDATE` and `DELETE` revoked; policies limited to `rms_app_select` and `rms_app_insert`).
- Confirmed `rms.sync_bill_order_active_flag()` (`SECURITY DEFINER SET search_path = pg_catalog, rms`, owned by `postgres`, `EXECUTE` revoked from non-owners) drives 3 triggers (`trg_bill_orders_sync_active`, `trg_bills_prevent_unvoid`, `trg_bills_sync_active_orders`): restricted `rms_app` grants do not block trigger updates when `bills.status` becomes `'VOID'`, `VOID` bills cannot revert to non-`VOID`, and `idx_bill_orders_active_order (order_id) WHERE is_active_bill = true` prevents double-billing.

### D. Financial Adjustments Verification (`001_initial_pg_schema.sql` §4.5, §6.4a)
- Confirmed `chk_fin_adj_lifecycle_fields` + `rms_app_insert` (`status = 'PENDING' AND settled_by_staff_id IS NULL AND settled_at IS NULL`) + `GRANT UPDATE (status, settled_by_staff_id, settled_at, note)` + `rms_app_update` (`USING status='PENDING'`, `WITH CHECK status IN ('SETTLED','CLOSED') AND settled_by_staff_id IS NOT NULL AND settled_at IS NOT NULL`) + `trg_fin_adj_lifecycle` (`enforce_financial_adjustment_lifecycle()`).
- Terminal (`SETTLED`/`CLOSED`) adjustments and all identity/reference/amount fields are immutable; `DELETE` is revoked.

### E. Reservation Protection Verification (`001_initial_pg_schema.sql` §4.6)
- Confirmed `ex_res_table_no_overlap EXCLUDE USING gist (table_id WITH =, slot_range WITH &&) WHERE (is_active = true AND is_override = false)`, `chk_res_assign_slot_range_valid` (non-empty, finite, `[)` half-open, `lower < upper`), `chk_res_assign_override_reason` (`>= 3` chars + non-null actor), and `trg_res_assign_override_guard` (requires active `OWNER`/`ADMIN`).
- Documented that Express must always source `assigned_by_staff_id` from the backend-authenticated `HttpOnly` `rms_session`, never trusting client-supplied staff IDs.

### F. Immutable History Verification (`001_initial_pg_schema.sql` §4.4–4.9, §6.5)
- Confirmed all 7 immutable tables (`audit_logs`, `order_activity_logs`, `payment_verifications`, `receipts`, `inventory_movements`, `reservation_status_history`, `order_request_history`) have `SELECT, INSERT` ONLY (`UPDATE`/`DELETE` revoked), zero `ON DELETE CASCADE` parent FKs (`ON DELETE RESTRICT` on `order_request_history`, `order_activity_logs`, `payment_verifications`, `receipts`, `reservation_status_history`, `inventory_movements`), and `DELETE` revoked on core parent entity tables (`orders`, `order_requests`, `bills`, `payments`, `reservations`, `ingredients`, `staff`).

### G. Supabase PostgreSQL 17 Role Provisioning Fix (`001_initial_pg_schema.sql` §2)
- **Root Cause Fixed:** Initial execution on Supabase PG `17.12` failed with `ERROR: 42501: permission denied to alter role` (`Only roles with the SUPERUSER attribute may alter roles with the SUPERUSER attribute`) because `ALTER ROLE rms_app WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;` explicitly passed `NOSUPERUSER` and `NOBYPASSRLS`, which PostgreSQL 17 `AlterRole()` restricts unconditionally to `SUPERUSER` even when those attributes are already `false`.
- **Least-Privilege Remediation:** Kept `CREATE ROLE ... NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` only when absent (`IF NOT EXISTS`), added explicit pre-check rejecting any elevated flags (`rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolbypassrls`), limited `ALTER ROLE` strictly to `ALTER ROLE rms_app WITH LOGIN NOINHERIT;`, and enforced post-alter assertions confirming all 6 mandatory flags (`login=t, inherit=f, super=f, createdb=f, createrole=f, bypassrls=f`) plus `0` memberships in `pg_auth_members` atomically inside the transaction.
- **Preflight & `SET ROLE` Analysis:** Documented the mandatory §1 read-only preflight verifying `postgres` holds `ADMIN OPTION` on `rms_app`, and documented why connecting as `postgres` + `SET ROLE rms_app` is NOT an equivalent replacement for direct `rms_app` login (`session_user` remains `postgres`, risking `RESET ROLE` escalation).

---

## 3. Reconciled Schema Counts (`39` App Tables + `1` Metadata Table = `40` Total)

In the target `rms` schema:
- **39 Application Tables:** All **38** operational/config tables migrated from SQLite (`001`–`008`) plus **`1`** new atomic sequence table (`rms.daily_sequences`).
- **1 Migration Metadata Table:** `rms.schema_migrations` (`id TEXT PRIMARY KEY`, `applied_at TIMESTAMPTZ`), read-only (`SELECT`) for `rms_app` and written solely by `postgres` during migrations.

| Metric | Exact Verified Count | Status |
|---|---:|---|
| Total tables in `rms` | **40** (`39` app + `1` `schema_migrations`) | **PASSED (Static)** |
| SQLite `001`–`008` column parity | **39/39** SQLite tables matched (`0` missing cols; `+2` PG design cols: `bill_orders.is_active_bill`, `reservation_table_assignments.slot_range`) | **PASSED (Static)** |
| Primary keys / Inline `UNIQUE` / `CHECK` | **40** PKs / **30** `UNIQUE` / **76** `CHECK` | **PASSED (Static)** |
| Foreign keys (`REFERENCES rms.*`) | **71** (`28` `RESTRICT`, `12` `CASCADE` non-historical only, `30` `SET NULL`, `1` `NO ACTION`) | **PASSED (Static)** |
| GiST exclusion constraints / Indexes | **1** (`ex_res_table_no_overlap`) / **43** (`12` unique + `31` non-unique) | **PASSED (Static)** |
| `SECURITY DEFINER` trigger functions / Triggers | **6** functions (all `SET search_path = pg_catalog, rms`, `EXECUTE` revoked from non-owners) / **8** triggers | **PASSED (Static)** |
| Tables with RLS enabled / Policies | **40 / 40** enabled / **92** explicit `rms_app` policies | **PASSED (Static)** |
| Grants to `PUBLIC`, `anon`, `authenticated`, `service_role` | **0** (all grants restricted to `rms_app` across 7 tiers: `8+19+2+1+2+7+1 = 40`) | **PASSED (Static)** |
| Local PostgreSQL 17 / Docker runtime execution | **0 runs** (`docker`, `psql`, `postgres`, `pg_ctl` not installed locally; live Supabase execution prohibited) | **NOT TESTED** |

---

## 4. What Passed, Failed, and Remains Unresolved

### Passed (Static & Structural Checks)
- Static parser/regex reconciliation of `001_initial_pg_schema.sql` against `server/src/db/migrations/001`–`008` confirmed zero missing columns, zero missing indexes, 40/40 RLS enablements, 40/40 policy tier coverage, `role_permissions` `SELECT`-only for `rms_app`, `daily_sequences` initial `last_val = 1` + monotonic protection, zero `ON DELETE CASCADE` on immutable history tables, and zero grants to `PUBLIC`/`anon`/`authenticated`/`service_role`.
- Verified `server/data/restaurant.db` (`4,096` bytes) and `restaurant.db-wal` / `restaurant.db-shm` remain untouched by Stage 2 inspection/edits.

### Failed / Not Tested
- **Failed:** None among executed static checks.
- **NOT TESTED (Pending PG 17 Runtime):** Live execution of `001_initial_pg_schema.sql` and behavioral testing of role privileges, RLS policies, triggers, concurrent `bill_orders` active uniqueness, concurrent `daily_sequences` upserts, `financial_adjustments` lifecycle transitions, and `reservation_table_assignments` GiST overlap rejection could **not** run because Docker/PostgreSQL 17 is unavailable locally and live Supabase execution is prohibited.

### Remaining Unresolved Items
1. **Runtime PostgreSQL 17 DDL & Behavioral Verification (`NOT TESTED`):** Must be executed in an isolated PG 17 database (or approved Supabase Dev `jaaekqbtaogejedyzyje`) once Stage 2 execution is approved.
2. **Out-of-Band `rms_app` Password & Render Env Secrets (`Requires Owner/Operator Action`):** Configure `rms_app` password via `ALTER ROLE rms_app WITH PASSWORD '...';` out-of-band and set Render runtime env vars (`DATABASE_URL` via Supavisor Session Mode `aws-1-ap-northeast-1.pooler.supabase.com:5432`, `SUPABASE_SERVICE_ROLE_KEY`).
3. **Bootstrap Data Preservation Import (`Requires Future Execution`):** Stop SQLite access → `PRAGMA wal_checkpoint(TRUNCATE);` → import preserved Primary Owner + existing `pin_hash`, `4` roles, `70` permissions, `1` `restaurant_settings`, and `4` `payment_configs` as `postgres` in one atomic `BEGIN ... COMMIT` transaction.
4. **Stage 3/4 Code Refactors (`Pending Implementation`):** Async `pg` adapter, `seedBootstrapData()` `SELECT`-only role_permissions verification under `rms_app`, `order-request.service.ts` two-step `financial_adjustments` (`PENDING → SETTLED`), `pg_advisory_xact_lock` + `SAVEPOINT` idempotency, `PATCH /api/kitchen/orders/:id/priority` TX + `expectedVersion`, `Asia/Kathmandu` `[startUtc, endUtc)` + `todayRevenue` `VOID` exclusion, and `rms-public` / `rms-private` Storage integration.
5. **Pre-Production Plan Upgrade (`Requires Owner Decision`):** Upgrade Supabase (`free` → `Pro + PITR`) and Render (`Free` → always-on) before live restaurant cutover.

---

## 5. Updated Stage 2 Deliverables

1. [001_initial_pg_schema.sql](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/db/migrations_pg/001_initial_pg_schema.sql) (`1,243` lines)
2. [002_verify_stage_2_schema.sql](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/db/migrations_pg/002_verify_stage_2_schema.sql) (`449` lines, `16` read-only checks)
3. [POSTGRESQL_MIGRATION_DESIGN.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/POSTGRESQL_MIGRATION_DESIGN.md)
4. [SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md)
5. [POSTGRESQL_SECURITY_RLS_MATRIX.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/POSTGRESQL_SECURITY_RLS_MATRIX.md)
6. [POSTGRESQL_UNRESOLVED_ISSUES.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/POSTGRESQL_UNRESOLVED_ISSUES.md)
7. [RMS_STAGE_2_FINAL_VALIDATION_REPORT.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/RMS_STAGE_2_FINAL_VALIDATION_REPORT.md)

**Stop Condition Active:** Awaiting human review and explicit approval before executing SQL in Supabase Dev or beginning Stage 3.
