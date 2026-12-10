# RMS — Stage 2 Final SQL Blocker Correction Report

- **Project:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Target Project:** Supabase PostgreSQL `17.12` (`resturant`, ref `jaaekqbtaogejedyzyje`, schema `rms`)
- **Scope:** Narrowly scoped Stage 2 final SQL & documentation blocker resolution (**unexecuted; zero live DB connection; zero application source edits; SQLite/WAL untouched**)
- **Date:** 2026-12-07

---

## 1. Executive Summary

All **6 mandatory Stage 2 SQL & concurrency blockers** have been corrected in `server/src/db/migrations_pg/001_initial_pg_schema.sql` and synchronized across `POSTGRESQL_MIGRATION_DESIGN.md`, `POSTGRESQL_SECURITY_RLS_MATRIX.md`, `SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md`, `POSTGRESQL_UNRESOLVED_ISSUES.md`, and `RMS_STAGE_2_FINAL_CORRECTION_REPORT.md`.

**Runtime Execution Note:** Local `docker` and `psql` binaries are not installed on this workstation, and connecting to live Supabase was explicitly prohibited. Therefore, **live PostgreSQL 17 runtime execution has NOT been performed yet** (`Not Verified` at runtime); full static SQL structural & object-count validation passed cleanly.

---

## 2. Blocker-by-Blocker Correction & Evidence

### Blocker 1 — Offline-Sync Advisory Locking (`POSTGRESQL_MIGRATION_DESIGN.md` §2, §3)
- **Previous Defect:** Draft SQL used `('x' || left(replace($1::uuid::text, '-', ''), 16))::bit(64)::bigint`, which fails at PostgreSQL runtime (`'x' || ...::bit(64)` attempts binary-digit parsing on `'x'` instead of a hex literal).
- **Correction Applied:** Replaced with valid PostgreSQL 17 built-in 64-bit SipHash over a namespaced canonical lowercase UUID:
  ```sql
  SELECT pg_advisory_xact_lock(hashtextextended('rms:offline_sync:' || $1::uuid::text, 0));
  ```
- **Multi-Instance & Lifecycle Guarantee:**
  - `pg_advisory_xact_lock(bigint)` acquires a database-wide exclusive transaction-scoped lock shared across all Express instances (no JS in-memory locks; Supavisor Session Mode safe because locks always release on `COMMIT`/`ROLLBACK`).
  - Serializes before reading `rms.offline_sync_records`. First TX sets `SAVEPOINT before_domain_work`; business conflict (`409`) executes `ROLLBACK TO SAVEPOINT before_domain_work` and inserts `'CONFLICT'` in the **same** TX before releasing the advisory lock; unexpected `500` rolls back cleanly with no stale `'PROCESSING'` state; duplicate/retry reads `'APPLIED'`/`'CONFLICT'` without re-executing or overwriting.

### Blocker 2 — Bill-Order Integrity (`001_initial_pg_schema.sql` §4.5, §6.3)
- **Correction Applied:**
  - **Removed `DELETE` permission** from `rms.bill_orders` (`GRANT SELECT` + `GRANT INSERT (bill_id, order_id)` only; `UPDATE` and `DELETE` revoked; `rms_app_delete` policy removed).
  - Historical bill-order associations are preserved permanently.
  - `rms.sync_bill_order_active_flag()` (`SECURITY DEFINER SET search_path = pg_catalog, rms`, owned by `postgres`, `EXECUTE` revoked from all non-owner roles) handles:
    1. `trg_bill_orders_sync_active` (`BEFORE INSERT OR UPDATE` on `rms.bill_orders`): checks parent `rms.bills` exists and derives `NEW.is_active_bill := (v_bill_status <> 'VOID')`.
    2. `trg_bills_prevent_unvoid` (`BEFORE UPDATE OF status` on `rms.bills`): raises `check_violation` if `OLD.status = 'VOID' AND NEW.status <> 'VOID'` (a `VOID` bill cannot be un-voided).
    3. `trg_bills_sync_active_orders` (`AFTER UPDATE OF status` on `rms.bills`): sets `bill_orders.is_active_bill = (NEW.status <> 'VOID')` only when `bills.status` transitions.
  - `idx_bill_orders_active_order ON rms.bill_orders (order_id) WHERE is_active_bill = true` continues preventing an order from belonging to more than one active bill, while cancelled orders (the sole application path that voids a bill in `order-request.service.ts:1023`) remain ineligible for re-billing in `createBillForOrders`.

### Blocker 3 — Financial Adjustment Lifecycle (`001_initial_pg_schema.sql` §4.5, §6.4a)
- **Correction Applied:**
  - Added table constraint `chk_fin_adj_lifecycle_fields`:
    - `status = 'PENDING'` requires `settled_by_staff_id IS NULL AND settled_at IS NULL`.
    - `status IN ('SETTLED', 'CLOSED')` requires `settled_by_staff_id IS NOT NULL AND settled_at IS NOT NULL`.
  - Restricted `rms_app_insert` policy strictly to `WITH CHECK (status = 'PENDING' AND settled_by_staff_id IS NULL AND settled_at IS NULL)`.
  - Preserved column-level `GRANT UPDATE (status, settled_by_staff_id, settled_at, note)` and RLS `rms_app_update` (`USING (status = 'PENDING') WITH CHECK (status IN ('SETTLED', 'CLOSED') AND settled_by_staff_id IS NOT NULL AND settled_at IS NOT NULL)`). Settled/closed adjustments cannot be modified; `DELETE` remains revoked.
- **Verified Source Compatibility Finding (`order-request.service.ts:1036, 1058, 1220, 1292`):**
  - Existing SQLite `order-request.service.ts` directly inserts `'BILL_VOIDED'` and `'BILL_RECALCULATED'` rows with `status = 'SETTLED'`. Documented in `POSTGRESQL_MIGRATION_DESIGN.md` and `POSTGRESQL_UNRESOLVED_ISSUES.md` that Stage 3/4 refactor **must** execute those 4 insertions as two steps inside the same transaction (`INSERT ... status='PENDING'` with unset settlement fields → `UPDATE ... SET status='SETTLED', settled_by_staff_id=$staffId, settled_at=now() WHERE id=$id AND status='PENDING'`).

### Blocker 4 — Reservation Ranges & Override Authority (`001_initial_pg_schema.sql` §4.6)
- **Correction Applied:**
  - Added `chk_res_assign_slot_range_valid` on `rms.reservation_table_assignments`:
    ```sql
    CONSTRAINT chk_res_assign_slot_range_valid CHECK (
      NOT isempty(slot_range)
      AND lower_inc(slot_range) = true
      AND upper_inc(slot_range) = false
      AND lower(slot_range) IS NOT NULL
      AND upper(slot_range) IS NOT NULL
      AND NOT lower_inf(slot_range)
      AND NOT upper_inf(slot_range)
      AND lower(slot_range) < upper(slot_range)
    )
    ```
  - Retained `ex_res_table_no_overlap`, `chk_res_assign_override_reason`, and `trg_res_assign_override_guard` (`enforce_reservation_override_authority()`, `SECURITY DEFINER`, `OWNER`/`ADMIN` check).
  - Documented across `POSTGRESQL_MIGRATION_DESIGN.md` & `POSTGRESQL_SECURITY_RLS_MATRIX.md` that Express **must** authenticate the actual acting staff member (`HttpOnly` `rms_session`), enforce `OWNER`/`ADMIN` RBAC authorization, and pass only that authenticated actor's `staff.id` into `assigned_by_staff_id`.

### Blocker 5 — Daily Sequence Integrity (`001_initial_pg_schema.sql` §4.9, §6.4b)
- **Correction Applied:**
  - Added `rms.prevent_daily_sequence_regression()` (`BEFORE UPDATE ON rms.daily_sequences`, `trg_daily_sequences_monotonic`, `SECURITY DEFINER SET search_path = pg_catalog, rms`, `EXECUTE` revoked from all non-owner roles) raising `check_violation` whenever `NEW.last_val < OLD.last_val`.
  - Retained `GRANT SELECT, INSERT` + `GRANT UPDATE (last_val, updated_at)` (`(prefix, biz_date)` immutable; `DELETE` revoked), atomic upsert (`INSERT ... ON CONFLICT (prefix, biz_date) DO UPDATE ... RETURNING`), deterministic multi-reference order (`BILL → PAY → RCP → RSV → REQ → ADJ`), and strict position 9 in global lock order (`restaurant_tables → orders → order_requests → bills → payments → reservations → ingredients → staff → daily_sequences`).

### Blocker 6 — Fixed System Roles (`001_initial_pg_schema.sql` §4.1, §6.2)
- **Correction Applied:**
  - Moved `rms.roles` from Tier 1 (Full CRUD) to **Tier 2 (`SELECT, INSERT, UPDATE` only — `DELETE` revoked from `rms_app`)**.
  - Added `rms.protect_system_roles()` (`BEFORE DELETE ON rms.roles`, `trg_roles_protect_system`, `SECURITY DEFINER SET search_path = pg_catalog, rms`, `EXECUTE` revoked) blocking deletion of `'OWNER'`, `'ADMIN'`, `'CHEF'`, and `'WAITER'`.
  - Verified `shared/src/permissions.ts` (`ROLE_PERMISSIONS`) defines the exact same four roles (`OWNER`, `ADMIN`, `CHEF`, `WAITER`), keeping `role_permissions` (`70` bootstrap rows) aligned and preserving the SQLite bootstrap import plan.

---

## 3. Reconciled Schema, Object & Security Validation Counts (Static Check)

| Metric | Exact Verified Count | Details / Verification Status |
|---|---:|---|
| **Total Tables in `rms`** | **40** | `39` application tables (`38` SQLite app + `daily_sequences`) + `1` `schema_migrations` (**Verified**) |
| **Primary Keys** | **40** | `34` `UUID`, `5` `TEXT`/composite PKs, `1` `(prefix, biz_date)` (**Verified**) |
| **Foreign Key `REFERENCES`** | **71** | `28` `RESTRICT`, `12` `CASCADE` (non-historical children/sessions/menu variants only), `30` `SET NULL`, `1` `NO ACTION` (`staff.role -> roles`) (**Verified**) |
| **Immutable History Tables** | **7** | `audit_logs`, `order_activity_logs`, `payment_verifications`, `receipts`, `inventory_movements`, `reservation_status_history`, `order_request_history` — zero `CASCADE` parent FKs (**Verified**) |
| **Inline `UNIQUE` Constraints** | **30** | Exact uniqueness invariants preserved (**Verified**) |
| **`CHECK` Constraints** | **74** | Includes `chk_fin_adj_lifecycle_fields`, `chk_res_assign_slot_range_valid`, `chk_res_assign_override_reason` (**Verified**) |
| **GiST Exclusion Constraints** | **1** | `ex_res_table_no_overlap` (`btree_gist`) (**Verified**) |
| **Explicit Indexes** | **43** | `12` unique/partial-unique + `31` non-unique B-tree indexes (**Verified**) |
| **Trigger Functions / Triggers** | **4 / 6** | All 4 (`protect_system_roles`, `sync_bill_order_active_flag`, `enforce_reservation_override_authority`, `prevent_daily_sequence_regression`) are `SECURITY DEFINER`, `SET search_path = pg_catalog, rms`, and have `EXECUTE` revoked from `PUBLIC, anon, authenticated, service_role, rms_app` (**Verified**) |
| **RLS Enabled Tables** | **40 / 40** | 100% coverage in `rms` (**Verified**) |
| **Explicit `rms_app` RLS Policies** | **92** | `9` (`FOR ALL`) + `60` (`20x3`) + `2` (`bill_orders`) + `6` (`2x3` ledgers) + `14` (`7x2` immutable) + `1` (`schema_migrations` `SELECT`) (**Verified**) |
| **Grants to `PUBLIC`/`anon`/`authenticated`/`service_role`** | **0** | Zero access anywhere in `rms` (**Verified**) |
| **PostgreSQL 17 Runtime Parse/Execute** | **0 runs** | `docker` / `psql` unavailable locally; live Supabase execution prohibited (**Not Verified at Runtime**) |

---

## 4. Remaining Risks & Recommendations

1. **Unverified Live PostgreSQL 17 DDL Execution (`Not Verified`):** First execution of `001_initial_pg_schema.sql` inside an actual PostgreSQL 17 parser/instance (local Docker PG 17 or Supabase Dev `jaaekqbtaogejedyzyje` upon owner approval) will serve as the first live syntax & trigger verification.
2. **Stage 3/4 Code Alignment Required (`Requires Future Implementation`):**
   - Two-step `financial_adjustments` creation in `order-request.service.ts:1036, 1058, 1220, 1292` (cannot insert directly as `'SETTLED'`).
   - Advisory lock + `SAVEPOINT` implementation (`hashtextextended('rms:offline_sync:' || $1::uuid::text, 0)`), `PATCH /api/kitchen/orders/:id/priority` TX + `expectedVersion`, `Asia/Kathmandu` `[startUtc, endUtc)` + `todayRevenue` `VOID` exclusion, `pg` type adapters, and Supabase Storage (`rms-public`/`rms-private`) integration.
3. **Out-of-Band Role Password & Bootstrap Import (`Requires Owner / Operator Action`):** Set `rms_app` password out-of-band after DDL execution and execute the stopped-SQLite WAL checkpoint + transactional bootstrap import preserving existing Primary Owner PIN hash, roles, permissions, settings, and payment configs.

**Final Recommendation:** Stage 2 SQL and documentation blockers are resolved statically. Present this package for independent review; once approved, test `001_initial_pg_schema.sql` against a PostgreSQL 17 target (Supabase Dev `jaaekqbtaogejedyzyje` or Docker PG 17) before setting `rms_app` credentials and starting Stage 3.
