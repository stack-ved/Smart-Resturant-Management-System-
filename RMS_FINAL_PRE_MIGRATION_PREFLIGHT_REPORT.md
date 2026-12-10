# RMS — Final Pre-Migration Preflight Report (Read-Only)

- **Target System:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Target Supabase Project Reference:** `jaaekqbtaogejedyzyje` (`resturant`, organization `RMS DEVELOPMENT`, region `ap-northeast-1`)
- **Prior Audits Reviewed:** `SUPABASE_MIGRATION_READINESS_REPORT.md`, `SUPABASE_MIGRATION_READINESS_AUDIT_V2.md`, `SUPABASE_PROJECT_VERIFICATION_REPORT.md`
- **Audit Mode:** Strictly Read-Only Preflight Verification
- **Audit Date:** 2026-12-07

> [!NOTE]
> **Epistemic Labels Used Throughout This Report:**
> - **VERIFIED:** Directly observed in local files, read-only SQLite/WAL inspection, `supabase_mcp` SQL/advisor outputs, or official Supabase documentation.
> - **NOT VERIFIED:** Could not be independently confirmed from available read-only tools/files.
> - **BLOCKED:** Required live Dashboard UI inspection could not run because `chrome_devtools` could not attach to Google Chrome (`DevToolsActivePort` unavailable).
> - **OWNER DECISION REQUIRED:** Architectural, operational, or business choice that only the system owner can authorize.

---

## 1. Executive Summary

- **SQLite State (`VERIFIED`):** `server/data/restaurant.db` (`4,096` bytes) currently holds **0 base tables** on disk; **all 39 tables, 8 migrations, and seed rows reside in the uncheckpointed `server/data/restaurant.db-wal` (`844,632` bytes, `205` WAL frames, `ckptSeq = 0`)**. Across all 39 tables, only bootstrap/migration records exist (`schema_migrations: 8`, `roles: 4`, `role_permissions: 70`, `restaurant_settings: 1`, `payment_configs: 4`, `staff: 1`) and **all 33 operational/transactional tables have `0` rows**.
- **Supabase Readiness (`VERIFIED` with `BLOCKED` Dashboard UI items):** Project `jaaekqbtaogejedyzyje` is `ACTIVE_HEALTHY` on `PostgreSQL 17.12` (`free` / `Nano` plan), completely empty of application tables, and supports schema isolation (`rms`), `btree_gist`, and a dedicated `NOBYPASSRLS` role (`rms_app`). However, two Dashboard-UI-only checks remain **BLOCKED** (`DevToolsActivePort` unavailable): the exact Supavisor Session Mode shard hostname (`aws-0` vs `aws-1`) and visual confirmation of the Dashboard Data API *Exposed schemas* field.
- **API Exposure & Security Lint (`VERIFIED`):** `public.rls_auto_enable()` (`SECURITY DEFINER`, `returns event_trigger`) currently has `EXECUTE` granted to `PUBLIC`, `anon`, and `authenticated`, triggering Supabase Security Advisor warnings `0028` and `0029` (`/rest/v1/rpc/rls_auto_enable`). Default ACLs on `public` auto-grant privileges to `anon`/`authenticated`/`service_role`, whereas a custom non-exposed `rms` schema does not.
- **Reconciled Schema Inventory (`VERIFIED`):** The V2 migration target reconciles to **40 tables** total: **39 application tables** (`38` existing operational/config tables from `001`–`008` + `1` new `daily_sequences` table) plus **`1` migration metadata table (`schema_migrations`)**.
- **Safety Compliance (`VERIFIED`):** Strictly read-only inspection only. Zero SQL writes, migrations, role changes, extension installs, source/config edits, or SQLite/WAL checkpoints/modifications occurred (verified via identical pre/post file byte counts and timestamps).

---

## 2. SQLite Data Assessment (`server/data/restaurant.db`)

### 2.1 File & WAL Inspection (`VERIFIED`)

Inspection was performed by reading raw file stats/WAL header bytes read-only and copying `restaurant.db`, `restaurant.db-wal`, and `restaurant.db-shm` into an ephemeral temporary directory (deleted immediately afterward) so the live files were never opened, locked, or checkpointed.

| File | Size (Bytes) | Last Modified (UTC) | Pre/Post Audit Status |
|---|---:|---|---|
| `server/data/restaurant.db` | `4,096` | `2026-12-06T09:45:22.005Z` | **VERIFIED** untouched (`0` base tables when read with `immutable=1`) |
| `server/data/restaurant.db-wal` | `844,632` | `2026-12-07T02:16:44.723Z` | **VERIFIED** untouched; valid WAL header (`magic=0x377f0682`, `format=3007000`, `pageSize=4096`, `ckptSeq=0`, **`205` pending WAL frames**, `0` trailing remainder bytes) |
| `server/data/restaurant.db-shm` | `32,768` | `2026-12-07T02:27:38.171Z` | **VERIFIED** untouched |

- **Pending WAL Activity (`VERIFIED`):** Because `ckptSeq = 0` and the base `.db` file is only 1 page (`4,096` bytes), **100% of the 39 tables, indexes, and records currently live exclusively inside the `205` WAL frames of `restaurant.db-wal`**.
- **Running Server Check & Consistent Export Requirement (`VERIFIED`):** No active `node` process was running during inspection (`Get-Process -Name node` returned none). Regardless, before any future data export or migration snapshot, any running RMS Node process **MUST** be stopped cleanly first and `PRAGMA wal_checkpoint(TRUNCATE);` executed against a closed/quiesced server—copying `restaurant.db` alone while ignoring `-wal` would yield an empty `0`-table file.

### 2.2 Exact Row Counts Across All 39 Tables (`VERIFIED`)

| Table Category | Table Name | Row Count | Classification Evidence (Zero PII Exposed) |
|---|---|---:|---|
| **Migration Metadata** | `schema_migrations` | `8` | `001_initial_schema` (`2026-12-06T09:45:22Z`) through `008_phase8_offline_sync` (`2026-12-07T02:16:44Z`) |
| **RBAC Bootstrap** | `roles` | `4` | Fixed roles (`OWNER`, `ADMIN`, `CHEF`, `WAITER`) seeded by `seedBootstrapData()` |
| **RBAC Bootstrap** | `role_permissions` | `70` | Permissions synced from `shared/src/permissions.ts` |
| **Settings Bootstrap** | `restaurant_settings` | `1` | Singleton `'default'` row with default seed values (`restaurant_name` = default seed value, `has_logo=0`, `has_contact=0`, `vat_percent=13`, `service_charge_enabled=0`, `menu_version=1`, `updated_at=2026-12-06T09:45:22.024Z`) |
| **Payment Bootstrap** | `payment_configs` | `4` | Default `ESEWA`, `KHALTI`, `CASH`, `BANK_TRANSFER` rows (`has_account_name=0`, `has_account_number=0`, `has_qr=0`, `updated_at=2026-12-06T09:45:22.024Z`) |
| **Staff Bootstrap** | `staff` | `1` | Single `OWNER` (`is_primary_owner=1`, `is_active=1`, bootstrap default username & display name, `created_at = updated_at = 2026-12-06T09:45:22.024Z`) |
| **Operational / Transactional (33 Tables)** | `audit_logs`, `bill_orders`, `bills`, `chef_assignments`, `customer_reviews`, `customer_sessions`, `discounts`, `financial_adjustments`, `food_categories`, `ingredients`, `inventory_movements`, `low_stock_alerts`, `menu_item_addons`, `menu_item_ratings`, `menu_item_sizes`, `menu_items`, `notifications`, `offline_sync_records`, `order_activity_logs`, `order_items`, `order_request_history`, `order_requests`, `orders`, `payment_verifications`, `payments`, `receipts`, `reservation_status_history`, `reservation_table_assignments`, `reservations`, `restaurant_tables`, `staff_sessions`, `table_merges`, `table_qr_tokens` | **`0` each** | Zero menu items, zero tables, zero orders, zero bills, zero payments, zero reservations, zero sessions, zero audit logs |

- **Data Origin Assessment (`VERIFIED`):** All rows match the initial `001`–`008` migrations and initial `seedBootstrapData()` run from `2026-12-06T09:45:22.024Z`. There are **zero customer, order, financial, or operational restaurant records** in the local SQLite database.
- **Migration Choice (`OWNER DECISION REQUIRED`):** Even though no operational records exist, the owner must confirm whether to initialize PostgreSQL cleanly via `seedBootstrapData()` (fresh primary owner PIN / settings setup) or migrate the existing bootstrap `staff` / `restaurant_settings` rows after a WAL checkpoint.

---

## 3. Supabase Connection Configuration (`jaaekqbtaogejedyzyje`)

| Inspection Item | Status | Finding & Compatibility Assessment |
|---|---|---|
| Project Identity & Region | **VERIFIED** | `resturant` (`jaaekqbtaogejedyzyje`), Org `RMS DEVELOPMENT`, Region `ap-northeast-1`, `PostgreSQL 17.12.0.002`, `ACTIVE_HEALTHY`. |
| Direct PostgreSQL Endpoint | **VERIFIED** | Host `db.jaaekqbtaogejedyzyje.supabase.co`, Port `5432`, `ssl = on`. **IPv6-only on `free` tier** (IPv4 add-on requires Paid plan). Suitable for IPv6-capable hosts, `pg_dump`, and migrations, but **fails from IPv4-only hosts**. |
| Supavisor Shared Pooler — Session Mode | **VERIFIED** (Port, IPv4, Compatibility) / **BLOCKED** (Exact Hostname Shard) | Port **`5432`**, **IPv4-reachable on every Supabase tier (including `free`)**. Hostname format per Supabase docs is `aws-[0\|1]-ap-northeast-1.pooler.supabase.com` with tenant-qualified username (`<role>.jaaekqbtaogejedyzyje`). **BLOCKED:** Exact `aws-0` vs `aws-1` shard prefix could not be verified from SQL catalogs or `get_project`, and Chrome DevTools could not connect to the Dashboard Connect modal (`DevToolsActivePort` missing). |
| Supavisor Shared Pooler — Transaction Mode | **VERIFIED** | Port **`6543`**, IPv4-reachable, intended for serverless/short-lived clients; **does not support named prepared statements**. Not recommended for persistent Express when Session Mode (`:5432`) is available. |
| Planned `pg` `Pool` Compatibility | **VERIFIED** | **Compatible via Supavisor Session Mode (`:5432`)** (or Direct `:5432` if Node host has IPv6). Session Mode preserves session state, multi-statement `BEGIN ... COMMIT` transactions, `SELECT ... FOR UPDATE` row locks, and prepared statements. Keep `pg` `Pool` `max` conservative (`10`–`15`) given `Nano` `max_connections = 60` (`200` max Supavisor client cap) shared with Supabase services. |

> [!IMPORTANT]
> **Action Before Phase 4 (`NOT VERIFIED`):** Open **Supabase Dashboard → Connect → Session pooler** for project `jaaekqbtaogejedyzyje` to copy the exact `aws-*-ap-northeast-1.pooler.supabase.com` hostname (never store or commit the password in source control).

---

## 4. API Schema Exposure (`jaaekqbtaogejedyzyje`)

| Inspection Item | Status | Evidence & Finding |
|---|---|---|
| Live Data API / PostgREST Status | **VERIFIED** | `pg_stat_activity` shows active `PostgREST 17.1` (`usename = 'authenticator'`). `get_advisors(security)` confirms `/rest/v1/` is active on `public`. |
| Current Exposed Schemas (DB Catalogs) | **VERIFIED** (Defaults) / **BLOCKED** (Dashboard UI List) | `pg_db_role_setting` shows no custom `pgrst.db_schemas` override on `authenticator`. `pg_default_acl` confirms `postgres` and `supabase_admin` auto-grant `SELECT/INSERT/UPDATE/DELETE` (tables), `USAGE/SELECT` (sequences), and `EXECUTE` (functions) on new `public` objects to `anon`, `authenticated`, and `service_role`. **BLOCKED:** Exact visual *Exposed schemas* textbox in Dashboard → Project Settings → Data API could not be inspected (`DevToolsActivePort` unavailable; expected default: `public, graphql_public`). |
| `rms` Schema Exclusion | **VERIFIED** | Schema `rms` does not exist yet (`0` conflicts). Per Supabase docs (*Using Custom Schemas*), custom schemas are **excluded from PostgREST Data API by default** unless explicitly added in Dashboard → API → *Exposed schemas* AND granted `USAGE` to `anon`/`authenticated`/`service_role`. Keeping `rms` out of *Exposed schemas* and revoking all grants from `PUBLIC, anon, authenticated` ensures complete Data API isolation. |
| `public.rls_auto_enable()` RPC Exposure | **VERIFIED** | `public.rls_auto_enable()` (`SECURITY DEFINER`, `returns event_trigger`, attached to DDL event trigger `ensure_rls`) currently has `EXECUTE` granted to **`PUBLIC`, `anon`, `authenticated`, `postgres`, `service_role`**. `get_advisors(security)` actively flags `0028_anon_security_definer_function_executable` and `0029_authenticated_security_definer_function_executable` referencing `/rest/v1/rpc/rls_auto_enable`. |
| Should `rls_auto_enable()` Privileges Be Reviewed Before Migration? | **VERIFIED** (`Yes`) | **Yes.** Even though PostgreSQL blocks direct invocation of functions returning `event_trigger`, exposing `EXECUTE` on a `SECURITY DEFINER` function in `public` triggers active security advisor warnings. Furthermore, `rls_auto_enable()`'s source (`prosrc`) checks `cmd.schema_name IN ('public')` and **skips `rms`**. Plan to: (1) review/revoke `EXECUTE` on `public.rls_auto_enable()` from `PUBLIC, anon, authenticated` (and optionally `service_role`) or keep event-trigger-only execution under `postgres`, and (2) explicitly run `ALTER TABLE rms.<table> ENABLE ROW LEVEL SECURITY` on every `rms` table. |

---

## 5. Deployment Assumptions

| Deployment Dimension | Status | Findings from Repository Inspection |
|---|---|---|
| Selected Production Node.js Host | **NOT VERIFIED** / **OWNER DECISION REQUIRED** | No hosting config (`Dockerfile`, `render.yaml`, `fly.toml`, `vercel.json`, `railway.json`, `.env`) exists in the repository. `README.md`, `package.json`, and `server/src/config/env.ts` assume generic Node.js `>= 22.12` (`v24.19.0` locally) running `node dist/index.js` on `PORT=4000`. |
| Host Network (IPv4 vs IPv6) | **NOT VERIFIED** | Unknown until host is selected. Note per Supabase docs that several common PaaS providers (e.g., Render, Vercel) are **IPv4-only**, requiring Supavisor Session Mode (`:5432`) because Free-tier Direct `:5432` is IPv6-only. |
| Persistent Local File Storage Availability | **NOT VERIFIED** / **OWNER DECISION REQUIRED** | `server/src/app.ts` and `server/src/security/upload.ts` currently write to local disk (`UPLOAD_DIR`, default `server/uploads`, and sibling `server/private_evidence`). Persistent VPS/on-prem restaurant hosts preserve disk across restarts; ephemeral cloud containers wipe local disk on every deploy/restart. |
| Deployment Concurrency & Connection Limits | **VERIFIED** (App & DB Architecture) / **NOT VERIFIED** (Target Scale) | `server/src/app.ts` uses single-process in-memory `SocketIOServer` (no Redis adapter), `app.set('trust proxy', 1)`, and `CLIENT_ORIGIN` CORS. On `jaaekqbtaogejedyzyje` (`Nano`), Postgres allows **`60`** total backend connections (`max_connections`), making a **single Node process** with `pg` `Pool` (`max: 10–15`) optimal. Scaling to multiple Node instances later would require a Socket.IO adapter (e.g., Redis) and careful connection-pool budgeting. |

---

## 6. Media Storage Assessment (Option A vs Option B)

Current workspace state (`VERIFIED`): `server/uploads` contains **0 files**, and `server/private_evidence` **does not exist yet**. `client/vite.config.ts` caches `^/uploads/(?!.*evidence).*` (`StaleWhileRevalidate`, max 120 entries, 14 days) and enforces `NetworkOnly` for `/api/*` and `/uploads/*evidence*`.

| Comparison Criterion | Option A: Persistent Server Storage (`server/uploads` + `server/private_evidence`) | Option B: Supabase Storage (Public Bucket + Private Bucket Proxied via `/api/evidence/:filename`) |
|---|---|---|
| **Reliability Across Redeploys** | High **only** on persistent VPS / local restaurant server with mounted volume; **fails** on ephemeral PaaS containers (files lost on redeploy). | High regardless of whether the Node.js host has ephemeral or persistent local disk. |
| **Cost & Limits** | Included with host disk; zero external bandwidth/storage fees. | Free tier allows **`1 GB`** total storage, **`50 MB`** max upload (exceeds RMS `2 MB` logo / `3 MB` image limits), **`10 GB`** bandwidth (`5 GB` cached + `5 GB` uncached). Overages/scaling require Pro plan. |
| **Offline & PWA Behavior** | **Preserved as-is:** `vite-plugin-pwa` `Workbox` already caches `/uploads/*` (`StaleWhileRevalidate`) and keeps `/api/evidence/*` `NetworkOnly`. Works even on local LAN outage if server is on-prem. | Public bucket URLs require either updating `vite-plugin-pwa` runtimeCaching regex to cache Supabase Storage CDN URLs (avoiding CORS/opaque cache pitfalls) OR proxying `/uploads/*` through Express. Payment evidence (`/api/evidence/:filename`) stays online-only `NetworkOnly`. |
| **Deployment & Code Impact** | Zero new SDKs, zero bucket setup, zero upload-service refactor (`multer` + `fs` already working). | Requires adding server-side Supabase Storage client/REST upload logic, private-bucket proxy streaming in `/api/evidence/:filename`, and server-only `SUPABASE_SERVICE_ROLE_KEY` (never sent to `client/`). |
| **Security Posture** | Public `/uploads` serves only magic-byte-validated `png/jpg/webp` (`index: false`); private evidence sits outside `/uploads` behind `/api/evidence/:filename` (RBAC `OWNER`/`ADMIN` + owning `customer_session` check). | Public bucket exposes menu/logo/QR images directly via Supabase CDN; **private** bucket keeps payment evidence non-public, served strictly via `/api/evidence/:filename` with existing Express RBAC/session checks (never generate unauthenticated public URLs for evidence). |
| **Backup & Rollback** | Backed up alongside host filesystem/volume snapshots and SQLite backup. | Note (`VERIFIED` docs): Supabase automated database backups (even on Pro) cover Postgres, **not** Storage object binaries; separate bucket sync/backup is needed if disaster recovery of images matters. |

- **Recommendation (`OWNER DECISION REQUIRED` — Do Not Implement Yet):**
  - If deploying the Node backend on a **single persistent VPS or local restaurant server**, recommend **Option A** (zero new dependencies, preserves existing offline `/uploads` caching and local-disk evidence isolation).
  - If deploying on **stateless/ephemeral cloud hosting** without persistent volumes, recommend **Option B** (keeping `/api/evidence/:filename` as an authenticated Express proxy over a **private** bucket, and keeping Workbox caching aligned for public menu media).

---

## 7. Final PostgreSQL Table & Security Inventory (Reconciled)

### 7.1 Table Count Reconciliation (`VERIFIED`)
- **Existing SQLite Schema (`001`–`008`):** **`39` tables total** = **`38` application tables** + **`1` migration metadata table (`schema_migrations`)**.
- **Proposed PostgreSQL Target (`rms` schema):** **`40` tables total** = **`39` application tables** (`38` existing + `1` new `daily_sequences`) + **`1` migration metadata table (`schema_migrations`)**.
  - *(Note: If Supabase CLI / MCP `apply_migration` is also used during deployment, Supabase separately maintains its internal `supabase_migrations.schema_migrations` table outside `rms`; custom Node migration tracking should stay distinct and not expose migration tables to `rms_app`.)*

### 7.2 Complete PostgreSQL Table, RLS & `rms_app` (`NOBYPASSRLS`) Privilege Matrix

All **39 application tables** reside in isolated non-exposed schema **`rms`**, have **`ALTER TABLE rms.<table> ENABLE ROW LEVEL SECURITY`**, **zero** policies for `anon` / `authenticated` / `PUBLIC` (all schema/table grants revoked), and explicit policies for **`rms_app`** (created with `LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`). Because `postgres` has `rolbypassrls = true`, the Express server **must connect as `rms_app`**, while `postgres` is used strictly for migrations.

| # | Table Name | Classification | Source | RLS Enabled + Zero `anon`/`authenticated` Access | `rms_app` (`NOBYPASSRLS`) Table Privileges | Notes / Special Hardening |
|---|---|---|---|---|---|---|
| 1 | `roles` | App (Config/RBAC) | `001` | Required | `SELECT, INSERT, UPDATE` *(or `SELECT, INSERT, UPDATE, DELETE`)* | Synced on bootstrap (`OWNER`, `ADMIN`, `CHEF`, `WAITER`) |
| 2 | `role_permissions` | App (Config/RBAC) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Mirrored from `shared/src/permissions.ts` |
| 3 | `staff` | App (Auth/RBAC) | `001` | Required | `SELECT, INSERT, UPDATE` | Holds `pin_hash` (`scrypt`); partial unique primary owner index |
| 4 | `staff_sessions` | App (Auth/Session) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Holds SHA-256 `token_hash`; `active_chef_id` FK |
| 5 | `restaurant_settings` | App (Config) | `001, 006, 008` | Required | `SELECT, INSERT, UPDATE` | Singleton `'default'` row (`menu_version`, tax/res config) |
| 6 | `restaurant_tables` | App (Core) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Lock anchor (`FOR UPDATE`) for merges & reservation approvals |
| 7 | `table_qr_tokens` | App (Auth/QR) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Holds signed `qr_token` & `qr_token_hash` (`TEXT`) |
| 8 | `table_merges` | App (Core) | `001` | Required | `SELECT, INSERT, UPDATE` | Tracks active/unmerged table merges |
| 9 | `food_categories` | App (Menu) | `001, 002` | Required | `SELECT, INSERT, UPDATE, DELETE` | Menu categories |
| 10 | `menu_items` | App (Menu) | `001, 002` | Required | `SELECT, INSERT, UPDATE, DELETE` | Prices in `NUMERIC(12,2)`, `allowed_spice_levels` `JSONB` |
| 11 | `menu_item_sizes` | App (Menu) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Size variants |
| 12 | `menu_item_addons` | App (Menu) | `001, 002` | Required | `SELECT, INSERT, UPDATE, DELETE` | Add-on variants |
| 13 | `customer_sessions` | App (Auth/Customer) | `001` | Required | `SELECT, INSERT, UPDATE` | Holds SHA-256 `session_token_hash` (`X-Customer-Session`) |
| 14 | `orders` | App (Core) | `001, 003` | Required | `SELECT, INSERT, UPDATE` | Optimistic `version`; `client_mutation_id UNIQUE` |
| 15 | `order_items` | App (Core) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Snapshot prices, `addons_json` `JSONB` |
| 16 | `chef_assignments` | App (Core) | `001` | Required | `SELECT, INSERT, UPDATE` | Chef claim/reassignment history |
| 17 | `order_requests` | App (Core) | `001, 007` | Required | `SELECT, INSERT, UPDATE` | Partial unique active `PENDING` per order + `client_mutation_id` |
| 18 | `order_request_history` | **App (Immutable History)** | `007` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | Append-only request workflow history |
| 19 | `order_activity_logs` | **App (Immutable Audit)** | `001` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | Append-only order timeline (`actor_id` stays `TEXT` or nullable UUID) |
| 20 | `bills` | App (Financial) | `001` | Required | `SELECT, INSERT, UPDATE` | Totals in `NUMERIC(12,2)`; `client_mutation_id UNIQUE` |
| 21 | `bill_orders` | App (Financial) | `001` | Required | `SELECT, INSERT, UPDATE, DELETE` | Add `is_active_bill` partial unique index preventing double-billing |
| 22 | `discounts` | App (Financial) | `001, 004` | Required | `SELECT, INSERT, UPDATE` | Bill discount records |
| 23 | `payment_configs` | App (Financial Config) | `001` | Required | `SELECT, INSERT, UPDATE` | PK `method TEXT`; account metadata + QR URL |
| 24 | `payments` | App (Financial) | `001, 005` | Required | `SELECT, INSERT, UPDATE` | Holds evidence path `/api/evidence/...`; non-cash duplicate ref unique index |
| 25 | `payment_verifications` | **App (Immutable Financial Ledger)** | `001` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | Append-only verification/cash-confirm decision log |
| 26 | `receipts` | **App (Immutable Financial Record)** | `001` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | Immutable `snapshot_json` `JSONB` receipt archive |
| 27 | `financial_adjustments` | **App (Financial Ledger)** | `007` | Required | **`SELECT, INSERT, UPDATE`** *(only settlement status updates allowed; `REVOKE DELETE`)* | Tracks `PENDING` → `SETTLED`/`WAIVED` refund/credit/extra-charge records (`REVOKE DELETE` recommended) |
| 28 | `reservations` | App (Reservations) | `001, 006` | Required | `SELECT, INSERT, UPDATE` | Holds `public_access_token_hash`, `version`, `client_mutation_id` |
| 29 | `reservation_status_history` | **App (Immutable History)** | `006` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | Append-only reservation state audit |
| 30 | `reservation_table_assignments` | App (Reservations) | `006` | Required | `SELECT, INSERT, UPDATE` | Add `slot_range TSTZRANGE` + `is_override` + `ex_res_table_no_overlap` (`btree_gist`) |
| 31 | `ingredients` | App (Inventory) | `001, 007` | Required | `SELECT, INSERT, UPDATE, DELETE` | Quantities in `NUMERIC(14,3)` |
| 32 | `inventory_movements` | **App (Immutable Ledger)** | `001, 007` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | Append-only stock delta ledger; partial unique `client_mutation_id` |
| 33 | `low_stock_alerts` | App (Inventory) | `007` | Required | `SELECT, INSERT, UPDATE` | Partial unique `(ingredient_id) WHERE status = 'ACTIVE'` |
| 34 | `customer_reviews` | App (Feedback) | `001, 006` | Required | `SELECT, INSERT, UPDATE` | One review per `order_id` (`UNIQUE`), moderation status |
| 35 | `menu_item_ratings` | App (Feedback) | `001, 006` | Required | `SELECT, INSERT, UPDATE` | Unique `(review_id, menu_item_id)` |
| 36 | `notifications` | App (Notifications) | `001, 007` | Required | `SELECT, INSERT, UPDATE, DELETE` | `dedup_key` partial unique index; scoped per role/staff/customer |
| 37 | `audit_logs` | **App (Immutable Security Audit)** | `001` | Required | **`SELECT, INSERT` ONLY** (`REVOKE UPDATE, DELETE`) | `entity_id TEXT` (supports UUIDs, `'default'`, `'ESEWA'`) |
| 38 | `offline_sync_records` | App (Offline Sync) | `001, 008` | Required | `SELECT, INSERT, UPDATE` | `client_mutation_id UNIQUE`, `entity_id TEXT`, conflict resolution state |
| 39 | `daily_sequences` | **App (New PG Sequence Counter)** | V2 Design | Required | `SELECT, INSERT, UPDATE` (`REVOKE DELETE`) | PK `(prefix, biz_date)`; atomic `ORD/BILL/PAY/RCP/RSV/REQ/ADJ` daily counter |
| 40 | `schema_migrations` | **Migration Metadata (Non-App)** | `001` / PG Runner | RLS enabled (or isolated from `rms_app`) | **`NONE` (or `SELECT` only) for `rms_app`**; managed by `postgres` | **NOT an application table.** Only migration runner (`postgres`) inserts migration versions |

---

## 8. Remaining Decisions Requiring Owner Approval (`OWNER DECISION REQUIRED`)

1. **Production Node.js Hosting & Network Topology:** Confirm where the Express + Socket.IO backend will be hosted (on-prem local server, persistent VPS, or ephemeral cloud PaaS), whether outbound IPv6 is supported, and confirm latency acceptability from Nepal (`Asia/Kathmandu`) to `ap-northeast-1` (Tokyo).
2. **Media Storage Selection (Option A vs Option B):** Choose between **Option A** (local persistent `server/uploads` + `server/private_evidence`) vs **Option B** (Supabase Storage public + private buckets with `/api/evidence/:filename` proxy).
3. **Local SQLite Bootstrap Data Handling:** Confirm whether to initialize Supabase PostgreSQL freshly via `seedBootstrapData()` (since all 33 operational tables have `0` rows) or export/preserve the existing bootstrap `staff` / `restaurant_settings` rows after a WAL checkpoint.
4. **Supabase Dashboard Checks (Manually Verified by Owner before Phase 4):**
   - Copy the exact **Supavisor Session Mode hostname** (`aws-*-ap-northeast-1.pooler.supabase.com:5432`) from Supabase Dashboard → *Connect* → *Session pooler* (keep password secret).
   - Confirm **Project Settings → Data API → *Exposed schemas*** excludes `rms` (or disable Data API altogether if unused), and approve revoking `EXECUTE` on `public.rls_auto_enable()` from `PUBLIC, anon, authenticated` to clear the two active Security Advisor warnings.
5. **Supabase Plan for Live Cutover (`free` vs `Pro`):** Acknowledge that `jaaekqbtaogejedyzyje` is currently on **`free` (`tier_free`)**—completely fine for Development & Staging, **insufficient for live restaurant production** due to no automated daily backups, no PITR, 7-day inactivity auto-pause, and 500 MB DB ceiling.
6. **Time Zone & Minor Operational Rules Confirmed in V2:**
   - Confirm **`Asia/Kathmandu`** (`UTC+05:45`) business-day boundaries (`[startUtc, endUtc)`) for reports, `todayRevenue`, `completedTodayCount`, and reservation time parsing.
   - Confirm whether updating `reservation_slot_buffer_minutes` applies only to future bookings or should re-validate existing `slot_range` assignments.

---

## 9. Recommended Next Migration Step

Upon owner approval of the decisions in Section 8, proceed to **Controlled Stage 1: PostgreSQL Schema Preparation (`jaaekqbtaogejedyzyje` Development Only)** without modifying the working SQLite application runtime yet:

1. **Supabase Schema & Security Foundation:**
   - Enable `btree_gist` in `extensions` (`CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;`).
   - Create isolated non-exposed schema `rms`, revoke `PUBLIC`/`anon`/`authenticated` schema access, review/revoke `EXECUTE` on `public.rls_auto_enable()` from `PUBLIC, anon, authenticated`, and provision the dedicated `NOBYPASSRLS` backend role `rms_app`.
   - Author `server/src/db/migrations_pg/001_initial_pg_schema.sql` implementing all **39 `rms` application tables** (including `daily_sequences`, `ex_res_table_no_overlap`, `idx_bill_orders_active_order`, explicit RLS policies on every table, and `SELECT, INSERT` immutability on the 7 audit/ledger/history tables) plus `schema_migrations` tracking.
2. **Stop Condition Active:** **No database writes, SQL executions, role creations, extension installations, source edits, or SQLite modifications have been performed.** Awaiting explicit owner approval to begin Stage 1.
