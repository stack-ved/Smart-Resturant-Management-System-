# RMS — Supabase Project Verification Report (Read-Only)

- **Target Supabase Project Reference:** `jaaekqbtaogejedyzyje`
- **Target System:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Audit Mode:** Strictly Read-Only Live Verification via `supabase_mcp` + Local Codebase Inspection
- **Audit Date:** 2026-12-07
- **Local Baseline:** Phases 1–8 completed and approved; V2 migration readiness audit (`SUPABASE_MIGRATION_READINESS_AUDIT_V2.md`) completed; Phase 9 has not started.

---

## 1. Executive Summary

- **Overall Readiness Verdict:** **COMPATIBLE FOR DEVELOPMENT MIGRATION** (with **zero schema conflicts**, **Postgres 17.12**, **`pgcrypto` installed**, **`btree_gist` available**, and **`NOBYPASSRLS` custom role creation supported**).
- **Important Production Caveats Identified (VERIFIED):**
  1. Project `jaaekqbtaogejedyzyje` is on the **`free` (`tier_free`)** plan (`Nano` compute), which has **no automated daily backups**, **no Point-in-Time Recovery (PITR)**, a **500 MB** recommended database ceiling, **60** max Postgres connections, and **auto-pauses after 7 days of low activity**. This is suitable for **Development & Staging**, but **MUST** be upgraded (or backed up externally) before real restaurant production cutover.
  2. The **Direct PostgreSQL endpoint** (`db.jaaekqbtaogejedyzyje.supabase.co:5432`) on Free tier is **IPv6-only**; persistent Node.js backends on IPv4 networks must use **Supavisor Session Mode (`port 5432`)**.
  3. Two existing Supabase default security lints exist on `public.rls_auto_enable()` (`SECURITY DEFINER` callable by `anon`/`authenticated`), and `rls_auto_enable()` only enforces RLS in `public`—so our migration DDL for the non-exposed `rms` schema must explicitly enable RLS on every table.
- **Safety Compliance:** Strictly read-only MCP tools (`get_project`, `list_organizations`, `get_organization`, `list_tables`, `list_extensions`, `list_migrations`, `get_advisors`, `get_issues`, `get_project_url`, `search_docs`, and `SELECT`-only `execute_sql`) were run. **Zero database objects, roles, extensions, records, or local files were created, altered, or exposed.**

---

## 2. Project Identity and Access Status

| Check Item | Status | Verified Finding / Evidence |
|---|---|---|
| Project `jaaekqbtaogejedyzyje` accessibility | **VERIFIED** | Reachable and inspected via `supabase_mcp` (`get_project`). |
| Project name & organization | **VERIFIED** | Name: `resturant`; Organization: `RMS DEVELOPMENT` (`ljfhcyorslxgawzwxnci`). |
| Project region | **VERIFIED** | `ap-northeast-1` (Tokyo). *(Note: evaluate latency from Nepal `Asia/Kathmandu` during staging tests.)* |
| Current project status | **VERIFIED** | `ACTIVE_HEALTHY` (created `2026-12-07T00:50:08.303178Z`). |
| Supabase plan / tier | **VERIFIED** | Plan: `free` (`tier_free`), `Nano` base compute (shared CPU, up to 0.5 GB RAM, 500 MB recommended DB size). |
| PostgreSQL version | **VERIFIED** | `PostgreSQL 17.12` (`17.12.0.002`, `release_channel: ga`, `aarch64-unknown-linux-gnu`), server `TimeZone = UTC`, `max_connections = 60`. |
| Intended Development project check | **VERIFIED** | Organization name is `RMS DEVELOPMENT` and project name is `resturant`, matching the intended Development project. |

---

## 3. PostgreSQL and Database Inspection

| Inspection Item | Status | Verified Finding |
|---|---|---|
| Existing schemas | **VERIFIED** | 12 schemas exist: `auth`, `extensions`, `graphql`, `graphql_public`, `information_schema`, `pg_catalog`, `pg_toast`, `pgbouncer`, `public`, `realtime`, `storage`, `vault`. |
| Existing tables & views in `public` | **VERIFIED** | **0 tables** and **0 views** in `public` (`pg_tables`, `information_schema.tables`, `pg_class` all empty). |
| Existing functions / triggers in `public` | **VERIFIED** | 1 function exists: `public.rls_auto_enable()` (`SECURITY DEFINER`), invoked by event trigger `ensure_rls` (`ddl_command_end`). It only auto-enables RLS for tables created in `public` (skips custom schemas such as `rms`). |
| Existing managed tables (`auth`, `storage`, `realtime`, `vault`) | **VERIFIED** | Only Supabase system tables exist (`auth.users = 0`, `storage.buckets = 0`, `storage.objects = 0`, `vault.secrets = 0`, `realtime.subscription = 0`). |
| Existing Supabase migrations (`list_migrations`) | **VERIFIED** | `[]` (0 user migrations applied). |
| Existing indexes & constraints in `public` | **VERIFIED** | None (no user tables exist). |
| Existing database roles | **VERIFIED** | Standard Supabase roles verified (`postgres`, `anon`, `authenticated`, `service_role`, `authenticator`, `supabase_admin`). |
| Conflicts with proposed `rms` schema | **VERIFIED** | Schema `rms` does **not** exist—zero naming conflicts. |
| Empty vs populated assessment | **VERIFIED** | Project is **completely clean / empty** of application tables and user data. |

---

## 4. Extension Availability

| Extension | Required by V2 Design? | Available on `jaaekqbtaogejedyzyje`? | Already Enabled? | Status & Notes |
|---|---|---|---|---|
| `pgcrypto` | Optional / Recommended (Node uses `crypto.randomUUID()`; PG 17 also has built-in `gen_random_uuid()`) | **VERIFIED** (`1.3`) | **VERIFIED** (Installed `1.3` in schema `extensions`) | Ready to use immediately. |
| `btree_gist` | **Required** for `EXCLUDE USING gist (table_id WITH =, slot_range WITH &&)` on `reservation_table_assignments` | **VERIFIED** (`1.7` available) | **VERIFIED** (Not yet installed: `installed_version: null`) | Listed in `supautils.privileged_extensions`, so `postgres` can enable it during Phase 3 (`CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;`). |
| `uuid-ossp` | Not required (do not enable) | **VERIFIED** (`1.1`) | **VERIFIED** (Already installed `1.1` in schema `extensions`) | Already installed by Supabase default; not needed by RMS. |

---

## 5. Security, Roles, Grants, and RLS Assessment

| Security Requirement (from V2 Design) | Status | Verified Live Evidence & Assessment |
|---|---|---|
| `anon` and `authenticated` roles exist | **VERIFIED** | Both exist with `rolsuper=false, rolcreaterole=false, rolbypassrls=false, rolcanlogin=false` (`statement_timeout`: `3s` / `8s`). |
| `postgres` role bypasses RLS | **VERIFIED** | `postgres` has `rolbypassrls = true`, `rolcreaterole = true`, `rolsuper = false`. Confirms V2 finding that connecting the Node app as `postgres` would bypass RLS. |
| `postgres` can create `rms` schema | **VERIFIED** | `has_database_privilege('postgres', current_database(), 'CREATE') = true`. |
| Dedicated `NOBYPASSRLS` backend role (`rms_app`) | **VERIFIED** (Supported) | `postgres` has `rolcreaterole = true`, and `supautils.reserved_roles` (`supabase_*, dashboard_user, pgbouncer, service_role*, authenticator*, authenticated*, anon*, supabase_privileged_role`) does **not** reserve `rms_app`. Role creation was not executed (read-only). |
| Non-exposed `rms` schema in PostgREST Data API | **VERIFIED** (Capability) / **NOT VERIFIED** (Dashboard Setting) | Placing RMS tables in schema `rms` isolates them from `public` (default exposed schema). Confirm in Supabase Dashboard → Project Settings → API → *Exposed schemas* that `rms` is excluded and never added. |
| Existing security advisor findings (`get_advisors` / `get_issues`) | **VERIFIED** | 2 warnings currently active on `public.rls_auto_enable()` (`anon_security_definer_function_executable`, `authenticated_security_definer_function_executable` via `/rest/v1/rpc/rls_auto_enable`). Recommend revoking `EXECUTE` on `public.rls_auto_enable()` from `anon` and `authenticated` (or leaving/hardening per Supabase guidance) during setup. |
| Table-level `SELECT, INSERT` restriction on immutable tables & RLS on all 39 tables | **VERIFIED** (Supported by Postgres 17 + `NOBYPASSRLS` role) | Standard PostgreSQL `REVOKE UPDATE, DELETE ... FROM rms_app` + `ENABLE ROW LEVEL SECURITY` works cleanly because `rms_app` is `NOBYPASSRLS`. Note: `rls_auto_enable()` only covers `public`, so DDL must explicitly enable RLS on all 39 `rms.*` tables and grant explicit `rms_app` policies. |
| Backend-only database access architecture | **VERIFIED** | Express + Socket.IO server acts as the sole DB client using `scrypt` PIN auth, `HttpOnly` `rms_session` cookies, and `X-Customer-Session` / `X-Reservation-Token`; zero DB credentials or Supabase keys in `client/`. |

---

## 6. Connection and Pooling Assessment

| Connection / Pooling Item | Status | Finding & Recommendation |
|---|---|---|
| Project API URL & Direct DB Host | **VERIFIED** | API URL: `https://jaaekqbtaogejedyzyje.supabase.co`; Direct host: `db.jaaekqbtaogejedyzyje.supabase.co:5432` (no credentials retrieved). |
| Direct PostgreSQL connection (`:5432`) | **VERIFIED** (Docs + Host) | Reaches Postgres directly, **IPv6-only on Free tier** (IPv4 add-on requires Paid plan). Suitable for IPv6 hosts, `pg_dump`, and migrations. |
| Supavisor Shared Pooler — Session Mode (`:5432`) | **VERIFIED** (Docs) / **NOT VERIFIED** (Exact `aws-*-ap-northeast-1` pooler host string) | IPv4-reachable on Free tier (`aws-[region].pooler.supabase.com:5432`). **Recommended for the RMS Node.js Express + `pg` `Pool` backend** because it supports multi-statement `BEGIN ... COMMIT` transactions, `SELECT ... FOR UPDATE` row locks, and prepared statements. Copy exact pooler hostname from Supabase Dashboard → *Connect* → *Session pooler* before Phase 4. |
| Supavisor Shared Pooler — Transaction Mode (`:6543`) | **VERIFIED** (Docs) | IPv4-reachable on Free tier, intended for serverless/short-lived clients; **incompatible with named prepared statements** unless disabled. Not recommended for persistent Express server when Session Mode is available. |
| Dedicated Pooler (PgBouncer `:6543`) | **NOT APPLICABLE** (Unavailable on Free Tier) | Paid plans only (`tier_free` uses Shared Supavisor). |
| Connection Limits | **VERIFIED** | `max_connections = 60` on Postgres 17.12 (`Nano`); documented Supavisor `Connection Pooler Max Clients = 200`. Supabase internal services (`auth`, `storage`, `PostgREST`) use baseline connections, so cap Node `pg` `Pool` (`max: 10`–`15`). |

---

## 7. Storage and Backup Assessment

| Storage / Backup Item | Status | Verified Finding |
|---|---|---|
| Supabase Storage availability | **VERIFIED** | `storage` schema & migrations (`82` rows) active; `storage.buckets` currently has **0 buckets** (`[]`). |
| Public/private bucket capabilities & file limits | **VERIFIED** (Docs) | Supports both public buckets (menu photos/logos/QR) and private buckets (payment evidence proxied via `/api/evidence/:filename`). Free tier limits: **50 MB** max file size per upload, **1 GB** total storage quota, **10 GB** bandwidth (5 GB cached + 5 GB uncached)—comfortably exceeding RMS limits (`2 MB` logos, `3 MB` images/evidence). |
| Local RMS media & private evidence | **VERIFIED** | Currently stored on disk in `server/uploads` and `server/private_evidence` (`server/src/security/upload.ts`); no files moved. |
| Automated Daily Backups | **VERIFIED** (Plan Restriction) | **NOT AVAILABLE on `free` (`tier_free`) plan** (Pro/Team/Enterprise only). Manual logical backups via `pg_dump` / `supabase db dump` are required on Free tier. |
| Point-in-Time Recovery (PITR) | **VERIFIED** (Plan Restriction) | **NOT AVAILABLE on `free` (`tier_free`) plan** (requires Pro+ plan and at least Small compute add-on). |
| Inactivity Auto-Pause Policy | **VERIFIED** (Docs) | Free-plan projects with low activity over 7 days may be paused automatically; Pro plan removes auto-pausing. |

---

## 8. Compatibility Matrix Against the V2 Migration Design

| # | V2 Migration Requirement | Local Code Status | Live `jaaekqbtaogejedyzyje` Status | Notes / Action Required |
|---|---|---|---|---|
| 1 | **39 RMS tables** (`001`–`008` + `schema_migrations`) | **VERIFIED** | **VERIFIED** (Compatible) | Target DB has no `rms` schema and 0 conflicting tables. |
| 2 | **UUID & TEXT identifier compatibility** | **VERIFIED** | **VERIFIED** (Compatible) | Postgres 17 supports `UUID` and `TEXT` natively; `audit_logs.entity_id`, `offline_sync_records.entity_id`, `notifications.entity_id`, `qr_token`, `*_number`, and 5 config/role/migration PKs stay `TEXT`. |
| 3 | **PostgreSQL transactions & `FOR UPDATE` locking** | **VERIFIED** (Refactor Planned) | **VERIFIED** (Compatible) | `max_connections = 60`, Supavisor Session Mode supports full TX & row locks. **Retained code fix:** `PATCH /api/kitchen/orders/:id/priority` (`server/src/routes/kitchen.routes.ts`) must be wrapped in a transaction with `FOR UPDATE` and `expectedVersion` validation during backend refactor. |
| 4 | **Reservation overlap exclusion constraint (`ex_res_table_no_overlap`)** | **VERIFIED** (Design Ready) | **VERIFIED** (Compatible) | `btree_gist` v1.7 is available in `supautils.privileged_extensions`; enable in `extensions` schema during schema setup. |
| 5 | **Atomic daily sequence allocation (`daily_sequences`)** | **VERIFIED** (Design Ready) | **VERIFIED** (Compatible) | Standard Postgres `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` fully supported on PG 17. |
| 6 | **`rms_app` role with `NOBYPASSRLS`** | **VERIFIED** (Design Ready) | **VERIFIED** (Compatible) | `postgres` has `rolcreaterole = true` and `rms_app` is not in `supautils.reserved_roles`. |
| 7 | **RLS enabled on all 39 RMS tables** | **VERIFIED** (Design Ready) | **VERIFIED** (Compatible) | Must be enabled explicitly in `rms` DDL (since `public.rls_auto_enable()` skips non-`public` schemas). |
| 8 | **UTC storage with `Asia/Kathmandu` reporting & reservation parsing** | **VERIFIED** (Refactor Planned) | **VERIFIED** (Compatible) | Target DB `TimeZone = UTC` verified; `TIMESTAMPTZ` + `AT TIME ZONE 'Asia/Kathmandu'` `[startUtc, endUtc)` queries supported natively in PG 17. |
| 9 | **Offline idempotency & conflict persistence** | **VERIFIED** | **VERIFIED** (Compatible) | `INSERT ... ON CONFLICT (client_mutation_id) DO NOTHING` + `FOR UPDATE` + `23505` handling fully supported. |
| 10 | **Existing PIN/session authentication (`scrypt`, `rms_session`, QR tokens)** | **VERIFIED** | **NOT APPLICABLE** (App-managed) | Remains in Express; zero dependency on `auth.users`. |
| 11 | **Private payment evidence (`/api/evidence/:filename`)** | **VERIFIED** | **VERIFIED** (Compatible) | Can remain on local persistent disk OR use a private `storage.buckets` bucket proxied by `/api/evidence/:filename` (within Free tier `50 MB`/file & `1 GB` limits). |
| 12 | **Payment verification & immutable receipt safeguards** | **VERIFIED** | **VERIFIED** (Compatible) | Enforced via minor-unit math, `FOR UPDATE` locks, and `REVOKE UPDATE, DELETE` from `rms_app` on immutable audit/ledger tables. |

---

## 9. Blockers and Unresolved Questions

### 9.1 Blockers
- **Development Blocker:** **NONE.** Project `jaaekqbtaogejedyzyje` is healthy, empty, on Postgres 17.12, and supports all V2 schema, extension, role, and locking requirements.
- **Production Cutover Blocker (Free Plan Limitations):** Because `jaaekqbtaogejedyzyje` is on the **`free` (`tier_free`)** plan, it lacks automated daily backups and PITR and can auto-pause after 7 days of inactivity. For live restaurant production (unlike Development), upgrading to **Pro + PITR** (or provisioning a paid production project) is strongly recommended.

### 9.2 Remaining Unresolved Questions (NOT VERIFIED)
1. **Exact Supavisor Session Pooler Hostname:** Retrieve the exact `aws-*-ap-northeast-1.pooler.supabase.com:5432` hostname from Supabase Dashboard → *Connect* → *Session pooler* (not exposed in SQL catalogs; **NEVER** commit credentials).
2. **PostgREST *Exposed Schemas* Confirmation:** Confirm in Supabase Dashboard → Project Settings → API that `rms` will remain excluded from *Exposed schemas*, and optionally revoke `EXECUTE` on `public.rls_auto_enable()` from `anon`/`authenticated`.
3. **Node Server Host Network & Latency:** Confirm whether the Node.js host uses IPv4 (requiring Supavisor Session Mode) or IPv6, and verify round-trip latency from Nepal to `ap-northeast-1` (Tokyo).
4. **Media Storage Decision:** Confirm whether `server/uploads` and `server/private_evidence` stay on persistent host disk or move to Supabase Storage buckets.
5. **Local SQLite Data (`server/data/restaurant.db` + `844,632`-byte WAL):** Confirm whether existing local SQLite rows are test/dev fixtures or live data requiring migration.

---

## 10. Recommended Next Step

1. Review this verification report (`SUPABASE_PROJECT_VERIFICATION_REPORT.md`) alongside `SUPABASE_MIGRATION_READINESS_AUDIT_V2.md`.
2. When ready to proceed, approve **PostgreSQL Schema Preparation (Phase 3)** for Development project `jaaekqbtaogejedyzyje`:
   - Enable `btree_gist` in `extensions`, create isolated schema `rms` + role `rms_app` (`NOBYPASSRLS`), author the 39-table + `daily_sequences` PostgreSQL schema with explicit RLS and immutable table privileges, and plan the async `pg` database adapter refactor (including the `PATCH /api/kitchen/orders/:id/priority` transaction + `expectedVersion` fix).
3. **Stopping here** — no migrations, SQL changes, role creation, extension installation, or application edits have been performed.
