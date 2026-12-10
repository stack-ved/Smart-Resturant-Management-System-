# RMS — Stage 2 Final Correction & Consolidation Report

- **Project:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Target Supabase Project:** `resturant` (`jaaekqbtaogejedyzyje`, PostgreSQL `17.12`, schema `rms`)
- **Audit Mode:** Stage 2 Correction & Consolidation Only (**Zero SQL Executed; Zero Application Source Edits; SQLite Untouched**)
- **Audit Date:** 2026-12-07

---

## 1. Files Inspected

### Stage 2 Artifacts Reviewed
- `server/src/db/migrations_pg/001_initial_pg_schema.sql`
- `POSTGRESQL_MIGRATION_DESIGN.md`
- `SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md`
- `POSTGRESQL_SECURITY_RLS_MATRIX.md`
- `POSTGRESQL_UNRESOLVED_ISSUES.md`

### Source & SQLite Schema Files Inspected
- `server/src/db/migrations/001_initial_schema.ts` through `008_phase8_offline_sync.ts`
- `server/src/db/migrator.ts`, `server/src/db/seed.ts`
- `server/src/services/reports.service.ts` (`settleFinancialAdjustment`)
- `server/src/services/reservation.service.ts` (`assertTableEligibleAndAvailable`, `approveReservation`, `assignReservationTable`, `checkInReservation`)
- `server/src/services/order-request.service.ts` (`financial_adjustments` inserts, `financial_adjustment_id`, `VOID` bill updates)
- `server/src/services/idempotency.service.ts`, `server/src/routes/sync.routes.ts`
- `server/src/routes/kitchen.routes.ts`, `server/src/routes/settings.routes.ts`, `server/src/routes/admin-orders.routes.ts`, `server/src/routes/reservation.routes.ts`, `server/src/routes/billing.routes.ts`, `server/src/routes/menu.routes.ts`
- Whole-repo scans across `server/src/**/*.ts` for `BEGIN IMMEDIATE`, `DELETE FROM`, `'VOID'`, `financial_adjustments`, `INSERT OR IGNORE`, `substr(`, `.changes`.

---

## 2. Corrections Made (`Corrected`)

1. **Runtime Role Alteration (`001_initial_pg_schema.sql` §2):**
   - Added unconditional `ALTER ROLE rms_app WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;` after `DO $$ CREATE ROLE ...` so Stage 1's `NOLOGIN` role is cleanly promoted to `LOGIN` while preserving `NOBYPASSRLS` and zero admin/ownership privileges (with no password embedded).
2. **Column-Level Update & Link Privileges (`001_initial_pg_schema.sql` §6.3–6.4, `POSTGRESQL_SECURITY_RLS_MATRIX.md`):**
   - `rms.financial_adjustments`: Replaced broad `UPDATE` with `GRANT UPDATE (status, settled_by_staff_id, settled_at, note)` + RLS `USING (status = 'PENDING') WITH CHECK (status IN ('SETTLED', 'CLOSED') AND settled_by_staff_id IS NOT NULL AND settled_at IS NOT NULL)`; `DELETE` revoked.
   - `rms.daily_sequences`: Replaced broad `UPDATE` with `GRANT UPDATE (last_val, updated_at)` preventing mutation of `(prefix, biz_date)`; `DELETE` revoked.
   - `rms.bill_orders`: Revoked all `UPDATE` privileges from `rms_app` and replaced table-wide `INSERT` with `GRANT INSERT (bill_id, order_id)` so `is_active_bill` is never directly writable by the application.
3. **Immutable Historical Record & Parent Deletion Protection (`001_initial_pg_schema.sql` §4.4–4.8, §6.2, §6.5):**
   - Changed parent FKs on immutable tables from `ON DELETE CASCADE` / `SET NULL` to **`ON DELETE RESTRICT`**: `order_request_history(request_id, order_id)`, `order_activity_logs(order_id)`, `payment_verifications(payment_id)`, `receipts(payment_id)`, `reservation_status_history(reservation_id)`, `inventory_movements(ingredient_id)` (plus `chef_assignments(order_id)`, `order_requests(order_id)`, `bill_orders(bill_id)`, `discounts(bill_id)`, `reservation_table_assignments(reservation_id, assigned_by_staff_id)`, `customer_reviews(order_id)`, `menu_item_ratings(menu_item_id)`).
   - Revoked `DELETE` from `rms_app` across all 20 core entity/financial/order/reservation/ingredient/staff/roles tables (preserving `DELETE` only on the 9 tables where verified workflows/junctions legitimately delete).
4. **Hardened `bill_orders` Trigger & Terminal `VOID` Lifecycle (`001_initial_pg_schema.sql` §4.5):**
   - Converted `rms.sync_bill_order_active_flag()` to `SECURITY DEFINER SET search_path = pg_catalog, rms` (owned by `postgres`), firing `BEFORE INSERT OR UPDATE` on `rms.bill_orders` (blocking any attempt to alter `is_active_bill` or `bill_id`), `BEFORE UPDATE OF status` on `rms.bills` (`trg_bills_prevent_unvoid` blocking `VOID` → non-`VOID`), and `AFTER UPDATE OF status` on `rms.bills` (`trg_bills_sync_active_orders`).
   - Revoked `EXECUTE` on `rms.sync_bill_order_active_flag()` from `PUBLIC, anon, authenticated, service_role, rms_app` (DML triggers do not require caller `EXECUTE`).
5. **Reservation Override Safeguards (`001_initial_pg_schema.sql` §4.6):**
   - Added `chk_res_assign_override_reason` CHECK constraint enforcing `is_override = false` → `override_reason = ''` and `is_override = true` → `length(btrim(override_reason)) >= 3 AND assigned_by_staff_id IS NOT NULL`.
   - Added `rms.enforce_reservation_override_authority()` (`SECURITY DEFINER`, `EXECUTE` revoked from all non-owner roles) via `trg_res_assign_override_guard` (`BEFORE INSERT OR UPDATE`) verifying `assigned_by_staff_id` belongs to an active `OWNER` or `ADMIN`.
6. **Eliminated Offline Sync `'PROCESSING'` Race (`001_initial_pg_schema.sql` §4.9, `POSTGRESQL_MIGRATION_DESIGN.md` §3):**
   - Removed `'PROCESSING'` from `offline_sync_records.status` CHECK (restoring `('APPLIED', 'CONFLICT', 'REJECTED')`).
   - Designed single-transaction **`pg_advisory_xact_lock` + `SAVEPOINT`** protocol covering all 7 lifecycle scenarios safely across multiple Express instances without JS locks.
7. **Global Lock Order & Adapter/Timezone/Test Updates (`POSTGRESQL_MIGRATION_DESIGN.md`, `SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md`, `POSTGRESQL_UNRESOLVED_ISSUES.md`):**
   - Added `daily_sequences` at position 9 of the global lock hierarchy (`restaurant_tables → orders → order_requests → bills → payments → reservations → ingredients → staff → daily_sequences`) and fixed multi-reference allocation order (`BILL → PAY → RCP → RSV → REQ → ADJ`).
   - Added `pg` adapter normalization rules (`NUMERIC`, minor units, `TIMESTAMPTZ`, custom OID `1082` `DATE`, `JSONB`, `BOOLEAN`), `Asia/Kathmandu` `[startUtc, endUtc)` + `todayRevenue` `VOID` bill fix, reservation buffer snapshot policy, Docker PostgreSQL 17 Stage 5 test strategy, and cleaned all settled owner decisions across the 5 artifacts.

---

## 3. Critical Issues Discovered During Audit

1. **Draft Offline Idempotency `'PROCESSING'` Rollback Race (`Corrected in Design`):** Rolling back a failed domain TX deleted the uncommitted `'PROCESSING'` row before a follow-up TX could record `'CONFLICT'`, opening a concurrency gap for duplicate retries. Fixed via **`pg_advisory_xact_lock(client_mutation_id)` + `SAVEPOINT`**.
2. **Stage 1 `rms_app` `NOLOGIN` Mismatch (`Corrected in SQL`):** Conditional `CREATE ROLE IF NOT EXISTS` would leave an existing `NOLOGIN` role unable to log in; fixed via unconditional `ALTER ROLE rms_app WITH LOGIN ... NOBYPASSRLS`.
3. **Immutable Ledger `ON DELETE CASCADE` Exposure (`Corrected in SQL`):** Six historical/ledger tables (`order_request_history`, `order_activity_logs`, `payment_verifications`, `reservation_status_history`, `inventory_movements`, plus `receipts.payment_id SET NULL`) previously allowed parent hard-deletes to cascade/nullify audit trails; changed to `ON DELETE RESTRICT` + `DELETE` revoked from `rms_app` on parent entity tables.
4. **`bill_orders.is_active_bill` & `UPDATE OF bill_id` Trigger Gap (`Corrected in SQL`):** Previous trigger only fired on `UPDATE OF bill_id` and allowed `rms_app` table-wide `INSERT`/`UPDATE`. Tightened to `BEFORE INSERT OR UPDATE` `SECURITY DEFINER` + `UPDATE` revoked + `INSERT (bill_id, order_id)` only + `trg_bills_prevent_unvoid`.
5. **Kitchen Priority Endpoint Missing TX & `expectedVersion` (`Requires Future Implementation`):** Confirmed `PATCH /api/kitchen/orders/:id/priority` (`kitchen.routes.ts:593–669`) runs outside a transaction and ignores `KitchenPrioritySchema.expectedVersion`.
6. **Verified `order_requests.financial_adjustment_id` Schema (`Verified`):** Direct check of `007_phase7_systems.ts:40` confirmed SQLite declares **no** FK on `financial_adjustment_id` (only `financial_adjustments.request_id` has an FK), preventing circular insert deadlocks.

---

## 4. Confirmed Owner Decisions Recorded (`Verified / Settled`)

- **Database & Pooler:** Supabase PostgreSQL 17 (`jaaekqbtaogejedyzyje`), private schema `rms`, Supavisor Session Mode `aws-1-ap-northeast-1.pooler.supabase.com:5432` (admin `postgres.jaaekqbtaogejedyzyje`, runtime `rms_app.jaaekqbtaogejedyzyje`; zero credentials committed).
- **Hosting & Storage:** Render Free (dev/demo); Supabase Storage (`rms-public` public bucket, `rms-private` private bucket proxied by Express `/api/evidence/:filename`).
- **Schema Security:** `rms` excluded from Data API *Exposed schemas*; auto-exposure disabled; `public.rls_auto_enable()` `EXECUTE` revoked from `PUBLIC, anon, authenticated, service_role`.
- **Bootstrap Preservation:** Preserve existing SQLite Primary Owner account + existing `scrypt` PIN hash, `4` roles, `70` role permissions, `restaurant_settings`, and `4` `payment_configs` via transactional import (`0` operational rows exist).
- **Reservation Buffer Rule:** Existing approved reservations keep their original `slot_range` when `reservation_slot_buffer_minutes` changes; only new reservations, explicit reassignments, or explicit detail updates recalculate slots.

---

## 5. Remaining Unresolved Issues & Future Actions

| Item | Category | Description |
|---|---|---|
| Out-of-band `rms_app` password & Render env secrets | **Requires Owner / Operator Action** | After Stage 2 approval & DDL execution, run `ALTER ROLE rms_app WITH PASSWORD '...'` out-of-band and configure Render secrets (`DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`). |
| Bootstrap WAL checkpoint & transactional import | **Requires Future Execution** | Stop SQLite access → `PRAGMA wal_checkpoint(TRUNCATE);` (`205` pending WAL frames) → import preserved bootstrap rows inside a `postgres` transaction. |
| Production plan upgrade (Supabase Pro + always-on Node) | **Requires Owner Decision (Pre-Prod)** | Free Supabase (`no backups/PITR`, 7-day auto-pause, `60` connections) & Render Free (spin-down) are dev/demo-only; upgrade before real restaurant cutover. |
| Nepal → Tokyo WAN / Render Free latency | **Not Verified** | Measure real Socket.IO + POS round-trip latency during Stage 4/5 staging tests. |
| Backend PG adapter, 34 TX conversions, `/priority` fix, `Asia/Kathmandu` bounds & Storage proxy | **Requires Future Implementation** | Deferred cleanly to Stage 3/4 (source code untouched in Stage 2). |

---

## 6. SQL Structural Validation Results (`Verified`)

Static structural check executed locally against `server/src/db/migrations_pg/001_initial_pg_schema.sql` (zero live DB connection/execution):
- `tableCount`: **40** (`uniqueTableCount: 40`)
- `rlsCount`: **40** (`missingRls: []`)
- `tierCounts`: Tier 1 (`9`) + Tier 2 (`20`) + Tier 3 (`1`) + Tier 4 (`2`) + Tier 5 (`7`) + Tier 6 (`1`) = **40** (`missingPolicy: []`)
- `immutableCascadeViolations`: **`[]`** (0 immutable tables have `ON DELETE CASCADE`)
- `nonRmsAppGrants`: **`[]`** (0 grants to `PUBLIC`, `anon`, `authenticated`, or `service_role`)
- `hasAlterRoleRmsAppLogin`: **`true`**
- `hasRevokeOnFunctions`: **`true`**
- `server/data/restaurant.db*`: **`4,096` bytes db / `844,632` bytes wal** (completely untouched).

---

## 7. Table / Index / Constraint / RLS / Policy / Grant Counts (`Verified`)

| Artifact Metric | Exact Verified Count | Notes |
|---|---:|---|
| **Total Tables in `rms`** | **40** | `39` application tables (`38` SQLite app + `daily_sequences`) + `1` `schema_migrations` |
| **Primary Keys** | **40** | `34` `UUID`, `5` non-UUID `TEXT`/composite PKs, `1` `(prefix, biz_date)` |
| **Foreign Key `REFERENCES`** | **71** | `28` `RESTRICT`, `12` `CASCADE`, `30` `SET NULL`, `1` `NO ACTION`; zero immutable tables use `CASCADE` |
| **Inline `UNIQUE` Constraints** | **30** | Exact token, number, username, `client_mutation_id`, and `order_id` invariants |
| **`CHECK` Constraints** | **74** | Includes enum checks, numeric bounds, `chk_fin_adj_lifecycle_fields`, `chk_res_assign_slot_range_valid`, and `chk_res_assign_override_reason` |
| **GiST Exclusion Constraints** | **1** | `ex_res_table_no_overlap` (`btree_gist`) on `rms.reservation_table_assignments` |
| **Explicit Indexes** | **43** | `12` unique/partial-unique indexes + `31` non-unique B-tree indexes |
| **Trigger Functions / Triggers** | **4 / 6** | `protect_system_roles` (1), `sync_bill_order_active_flag` (3), `enforce_reservation_override_authority` (1), `prevent_daily_sequence_regression` (1) |
| **Tables with RLS Enabled** | **40 / 40** | `100%` coverage in `rms` |
| **Explicit `rms_app` RLS Policies** | **92** | `9` (`FOR ALL`) + `60` (`20x3`) + `2` (`bill_orders`) + `6` (`2x3` ledgers) + `14` (`7x2` immutable) + `1` (`schema_migrations` `SELECT`) |
| **Public/Anon/Auth/Service Grants** | **0** | All schema, table, sequence, and function privileges revoked |

---

## 8. Security Review Results (`Verified`)

- **`NOBYPASSRLS` Runtime Enforcement:** Confirmed `rms_app` is altered with `LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`, ensuring all RLS policies and column-level grants bind the Express backend at runtime.
- **No `anon`/`authenticated`/`PUBLIC`/`service_role` Leakage:** Zero schema/table/function/default grants exist for PostgREST roles; `rms` stays excluded from Data API *Exposed schemas*.
- **Least-Privilege Write Scope:** `rms_app` has zero `DELETE` on entity/financial/order/staff/ingredient tables, zero `UPDATE`/`DELETE` on the 7 immutable tables, column-only `UPDATE` on `financial_adjustments` and `daily_sequences`, zero write access to `bill_orders.is_active_bill` and `schema_migrations`, and zero `EXECUTE` grants on `SECURITY DEFINER` triggers.
- **No Secrets Embedded:** Zero passwords, keys, PIN hashes, or tokens appear in any Stage 2 SQL or Markdown file.

---

## 9. Exact Next Steps for Stage 2 Approval

1. **Independent Review (`Pending Owner Approval`):** Review [001_initial_pg_schema.sql](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/db/migrations_pg/001_initial_pg_schema.sql) and this report alongside [POSTGRESQL_MIGRATION_DESIGN.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/POSTGRESQL_MIGRATION_DESIGN.md), [SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/SQLITE_TO_POSTGRESQL_TABLE_MAPPING.md), [POSTGRESQL_SECURITY_RLS_MATRIX.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/POSTGRESQL_SECURITY_RLS_MATRIX.md), and [POSTGRESQL_UNRESOLVED_ISSUES.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/POSTGRESQL_UNRESOLVED_ISSUES.md).
2. **Approve Stage 2 Execution & Stage 3 Start (Only After Explicit Sign-Off):**
   - Execute `001_initial_pg_schema.sql` against Supabase Dev `jaaekqbtaogejedyzyje` as `postgres`.
   - Set `rms_app` password out-of-band (`ALTER ROLE rms_app WITH PASSWORD '...';`).
   - Run the transactional SQLite WAL-checkpoint + bootstrap data import preserving existing Owner PIN hash, roles, permissions, settings, and payment configs.
   - Begin Stage 3 (`DbAdapter` / `TxClient`, Docker PostgreSQL 17 test setup, and `pg` dependency installation).
