# RMS — Stage 2 Controlled Supabase Execution Guide

- **Target Supabase Project:** `resturant` (Ref: `jaaekqbtaogejedyzyje`, PostgreSQL `17.12`, Region: `ap-northeast-1`)
- **Target Schema:** `rms` (private, non-exposed)
- **Runtime Application Role:** `rms_app` (`LOGIN`, `NOINHERIT`, `NOBYPASSRLS`)
- **Planned App Connection Method:** Supavisor Session Mode (`aws-1-ap-northeast-1.pooler.supabase.com:5432`, DB `postgres`, user `rms_app.jaaekqbtaogejedyzyje`)
- **Execution SQL File:** `server/src/db/migrations_pg/001_initial_pg_schema.sql`
- **Verification SQL File:** `server/src/db/migrations_pg/002_verify_stage_2_schema.sql`

> [!CAUTION]
> **DO NOT DELETE OR MODIFY LOCAL SQLITE FILES!**
> Keep `server/data/restaurant.db`, `server/data/restaurant.db-wal` (`1.15 MB` pending WAL activity), and `server/data/restaurant.db-shm` completely untouched, un-checkpointed, and un-deleted. They hold the preserved Primary Owner PIN hash, roles, permissions, settings, and payment configs required for the later bootstrap import stage.

---

## 1. Pre-Execution Checks in Supabase Dashboard

Before executing `001_initial_pg_schema.sql`, open **Supabase Dashboard → Project `jaaekqbtaogejedyzyje`** and verify all 4 prerequisites:

1. **Project Health & API Exposure (`Project Settings → Data API`):**
   - Confirm Project Status is **Active / Healthy** (`PostgreSQL 17.12`).
   - Confirm **`rms`** is **NOT** in *Exposed schemas* and **automatic table exposure is disabled**.
2. **Pre-Flight Database State Check (Read-Only SQL in `SQL Editor` running as `postgres`):**
   Run the following read-only check first:
   ```sql
   SELECT current_user AS runner, version();

   -- Expect 0 tables in rms prior to Stage 2 execution
   SELECT table_name
   FROM information_schema.tables
   WHERE table_schema = 'rms'
   ORDER BY table_name;

   -- Inspect Stage 1 rms_app role and confirm postgres holds ADMIN OPTION (PG 17 CREATEROLE check)
   SELECT
     r.rolname,
     r.rolcanlogin,
     r.rolinherit,
     r.rolbypassrls,
     pg_has_role(current_user, r.oid, 'MEMBER') AS has_member,
     EXISTS (
       SELECT 1
       FROM pg_auth_members m
       JOIN pg_roles mgr ON mgr.oid = m.member
       WHERE m.roleid = r.oid
         AND mgr.rolname = 'postgres'
         AND m.admin_option = true
     ) AS postgres_can_alter_role
   FROM pg_roles r
   WHERE r.rolname = 'rms_app';

   -- Confirm btree_gist is available in supautils.privileged_extensions
   SELECT name, default_version, installed_version
   FROM pg_available_extensions
   WHERE name IN ('pgcrypto', 'btree_gist');
   ```
   - **Expected:** `runner = 'postgres'`, `0` existing tables in `rms`, `rms_app` either does not exist yet or shows `rolsuper = false`, `rolcreatedb = false`, `rolcreaterole = false`, `rolbypassrls = false`, and `postgres_can_alter_role = true`, and `btree_gist` is listed.
   - **Why `001_initial_pg_schema.sql` only runs `ALTER ROLE rms_app WITH LOGIN NOINHERIT;`:** On Supabase PostgreSQL 17, `postgres` is `NOSUPERUSER` (`rolcreaterole = true`). In PG 17 `AlterRole()`, specifying `NOSUPERUSER` or `NOBYPASSRLS` requires `SUPERUSER` even when those flags are already `false`. `001_initial_pg_schema.sql` now alters **only** `LOGIN` and `NOINHERIT` and explicitly asserts all 6 security flags plus zero role memberships from `pg_roles` and `pg_auth_members`.
   - **If `postgres_can_alter_role = false` (One-Time Manual Preflight Remediation Only When Needed):** Do **NOT** grant `SUPERUSER` or `BYPASSRLS` to resolve it. First verify `rms` still has `0` tables and `rms_app` owns `0` shared dependencies:
     ```sql
     SELECT count(*) AS owned_objects
     FROM pg_shdepend d
     JOIN pg_roles r ON r.oid = d.refobjid
     WHERE r.rolname = 'rms_app';
     ```
     If `owned_objects = 0`, inspect why `postgres` lacks `ADMIN OPTION` (`SELECT r.rolname, m.admin_option FROM pg_auth_members a JOIN pg_roles tgt ON tgt.oid = a.roleid JOIN pg_roles r ON r.oid = a.member WHERE tgt.rolname = 'rms_app';`) and obtain admin intervention (`GRANT rms_app TO postgres WITH ADMIN OPTION;`)—or if authorized as an unused empty role created without `postgres` admin, drop and recreate `rms_app` cleanly as `postgres` (`CREATE ROLE rms_app LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;`) **before** re-running `001_initial_pg_schema.sql`. Re-run the Section 1 preflight check to confirm `postgres_can_alter_role = true` first.
3. **Verify `public.rls_auto_enable()` Revocation:**
   ```sql
   SELECT grantee, privilege_type
   FROM information_schema.routine_privileges
   WHERE routine_schema = 'public' AND routine_name = 'rls_auto_enable';
   ```
   Confirm `PUBLIC`, `anon`, `authenticated`, and `service_role` no longer hold `EXECUTE`.

---

## 2. Exact SQL File & Execution Method

- **Exact Migration File to Execute:** `server/src/db/migrations_pg/001_initial_pg_schema.sql` (`1,196` lines, wrapped in `BEGIN; ... COMMIT;`).
- **Recommended Execution Method (Supabase SQL Editor):**
  1. Open **Supabase Dashboard → SQL Editor → New query** (do **not** run via Supavisor Transaction Mode `:6543`; Dashboard SQL Editor connects directly as `postgres`).
  2. Copy the **entire** contents of `server/src/db/migrations_pg/001_initial_pg_schema.sql` verbatim from line 1 (`BEGIN;`) through the final `COMMIT;` (`1,243` lines).
  3. Paste into a single query tab and click **Run** once.
  4. Confirm output completes cleanly with `Success. No rows returned` (plus informational `NOTICE` messages for `IF NOT EXISTS` objects) and zero `ERROR` lines.

---

## 3. Required Transaction Precautions

1. **All-or-Nothing Atomic Execution:** Keep the outer `BEGIN;` and `COMMIT;` intact. Do **not** split `001_initial_pg_schema.sql` into partial manual chunks—splitting breaks atomicity across role alteration, RLS enablement, grants, and `schema_migrations` tracking.
2. **Never Execute Twice Without Reviewing:** Although `CREATE IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP POLICY IF EXISTS`, and `ON CONFLICT DO NOTHING` make the file re-runnable, always run `002_verify_stage_2_schema.sql` first if any uncertainty arises.
3. **Never Run Runtime Queries as `postgres`:** `001_initial_pg_schema.sql` runs as `postgres` strictly because `postgres` owns the schema/triggers/RLS definitions. Application code must later use `rms_app`.

---

## 4. Post-Execution Verification Queries & Expected Results

Immediately after `001_initial_pg_schema.sql` commits:

1. Open a new tab in **Supabase SQL Editor** and paste the entire read-only script from **`server/src/db/migrations_pg/002_verify_stage_2_schema.sql`**.
2. Click **Run**. Every check returns a deterministic `check_name`, `observed`, `expected`, and `status` (`PASS` / `FAIL`):

| Check in `002_verify_stage_2_schema.sql` | Expected Output (`status = PASS`) |
|---|---|
| `01_expected_40_tables` | `count=40 missing=0 extra=0` (`39` app tables + `schema_migrations`) |
| `02_rls_enabled_all_40_tables` | `enabled=40 disabled=0` |
| `03_rls_policies_count_and_target` | `total=92 non_rms_app=0` |
| `04_explicit_indexes_count` | `total=43 unique=12 non_unique=31` |
| `05_foreign_and_primary_keys` | `pks=40 fks=71` |
| `06_gist_exclusion_constraint` | `ex_res_table_no_overlap` |
| `07_triggers_and_security_definer_functions` | `triggers=8 fns=6 secdef_pinned=6` (`search_path=pg_catalog, rms`, `0` non-owner `EXECUTE` grants verified in check `09`) |
| `08_rms_app_role_attributes` | `login=t inherit=f super=f createdb=f createrole=f bypassrls=f` |
| `09_zero_public_anon_auth_service_grants` | `bad_grants=0 schema_public=f schema_anon=f schema_auth=f schema_svc=f` |
| `10_role_permissions_select_only` | `privs={SELECT} policies=rms_app_select` |
| `11_daily_sequences_protection` | `upd_cols={last_val,updated_at} del=f ins_check=(last_val = 1)` |
| `12_bill_orders_protection` | `tbl_privs={SELECT} ins_cols={bill_id,order_id} upd=f del=f` |
| `13_financial_adjustments_protection` | `upd_cols={note,settled_at,settled_by_staff_id,status} del=f` |
| `14_schema_migrations_permissions_and_row` | `privs={SELECT} row_present=t` (`id = '001_initial_pg_schema'`) |
| `15_immutable_history_tables` | `bad_privs=0 cascade_fks=0` across all 7 immutable tables (`audit_logs`, `order_activity_logs`, `payment_verifications`, `receipts`, `inventory_movements`, `reservation_status_history`, `order_request_history`) |
| `16_rms_app_membership_and_admin_restrictions` | `member_of=0 bad_holders=0 postgres_can_manage=t` (`rms_app` belongs to 0 roles, zero non-admin holders, `postgres` retains `ADMIN OPTION`/management) |

*(Note: Check `16` was added beyond the original 15 checks specifically to verify `pg_auth_members` membership and `ADMIN OPTION` invariants after PostgreSQL 17 role-provisioning remediation.)*

---

## 5. Recovery Instructions if Execution Fails

Because `001_initial_pg_schema.sql` is wrapped inside `BEGIN; ... COMMIT;`:
1. **If any statement inside the transaction errors:** PostgreSQL automatically aborts the entire transaction and rolls back all schema, table, trigger, policy, and grant changes cleanly (even `CREATE EXTENSION` and `ALTER ROLE` roll back on transaction abort).
2. **Confirm clean state:** Re-run the Section 1 read-only inspection (`information_schema.tables WHERE table_schema = 'rms'`) to verify `0` partial tables were left behind.
3. **If SQL Editor ran without outer transaction or partial objects exist:** Do **not** improvise partial patches. Inspect the exact failing statement/error, and if resetting an empty pre-data `rms` schema on dev is explicitly needed, run `ROLLBACK;` first, diagnose why the statement failed, and obtain approval before dropping/recreating `rms`.

---

## 6. Out-of-Band `rms_app` Password Configuration (No Secrets in Repo)

Only **after** `001_initial_pg_schema.sql` and `002_verify_stage_2_schema.sql` pass 100%:
1. Generate a high-entropy random password locally (e.g., 32+ URL-safe characters without ambiguous shell/URI characters like `@`, `:`, `/`, `?`, `#`, `%` so URI parsing never misbehaves).
2. In Supabase SQL Editor, execute out-of-band (and immediately close/clear the tab — **never save or commit this snippet**):
   ```sql
   ALTER ROLE rms_app WITH PASSWORD '<paste-generated-password-here>';
   ```
3. Store the resulting runtime URI **only** in your Render Environment Variables (Stage 3/4), using Supavisor Session Mode:
   - Host: `aws-1-ap-northeast-1.pooler.supabase.com`
   - Port: `5432`
   - Database: `postgres`
   - User: `rms_app.jaaekqbtaogejedyzyje`
   - SSL: `sslmode=require`
4. **Stage 3 Connectivity Note (`SET ROLE` Rejected as Primary Architecture):** Verify during Stage 3 connectivity testing that Supavisor Session Mode accepts direct login as `rms_app.jaaekqbtaogejedyzyje`. Do **not** fall back to connecting Express as `postgres` + `SET ROLE rms_app`, because `session_user` would remain `postgres` (`rolbypassrls = true`), permitting `RESET ROLE` privilege escalation if application SQL were compromised.

---

## 7. Operations That MUST NOT Be Performed Yet

Do **NOT** perform any of the following during Stage 2 DDL execution:
- Do **NOT** migrate or import SQLite bootstrap data yet (do not insert into `staff`, `roles`, `role_permissions`, `restaurant_settings`, or `payment_configs`).
- Do **NOT** checkpoint, truncate, delete, or overwrite `server/data/restaurant.db`, `restaurant.db-wal`, or `restaurant.db-shm`.
- Do **NOT** create `rms-public` / `rms-private` Storage buckets or upload media yet unless separately scheduled.
- Do **NOT** expose `rms` in Supabase Dashboard → Data API → *Exposed schemas*.
- Do **NOT** begin Stage 3 source refactoring (`pg` package install, `server/src/**`, `client/src/**`).
- Do **NOT** commit database passwords, `SUPABASE_SERVICE_ROLE_KEY`, or connection URIs anywhere in the repository.
