# RMS — Production Audit & Test Results

- **Project:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Workspace:** `C:\Users\Bipin\Desktop\resturanrt management system`
- **Audit Date:** 2026-12-10
- **Scope:** Read-only technical verification, isolated automated tests, TypeScript checks, static security/architecture scans, and read-only copies of SQLite live & backup databases. Zero production files, SQLite/WAL data, or Supabase objects were modified.

---

## 1. Exact Test & Verification Runs Executed

| # | Check / Command | Environment & Isolation | Outcome | Exact Counts / Result |
|---|---|---|---|---|
| 1 | `npm run test --workspace=shared -- --reporter=verbose` | Local sandbox | **PASS** | `1` file, **`7` passed**, `0` failed, `0` skipped (`2.13s`) |
| 2 | `npm run test --workspace=server -- --reporter=verbose` | Sandbox (`BypassSandbox: false`) | **BLOCKED (Sandbox)** | `9` files, **`30` failed** (`connect EACCES 127.0.0.1:51xxx` due to Windows sandbox loopback restriction) |
| 3 | `npm run test --workspace=server -- --reporter=verbose` | Host (`BypassSandbox: true`, `:memory:` SQLite + `os.tmpdir()` uploads) | **PASS** | `9` files, **`30` passed**, `0` failed, `0` skipped (`5.37s`) |
| 4 | `npm run test --workspace=client -- --reporter=verbose` | Local sandbox (`jsdom` + `fake-indexeddb` + mocked `fetch`) | **PASS** *(w/ stderr warnings)* | `9` files, **`22` passed**, `0` failed, `0` skipped (`10.79s`); `3` React `act(...)` warnings on `NetworkProvider`/`NotificationBell` in `Phase8OfflinePwa.test.tsx` |
| 5 | `npm run typecheck --workspace=shared / server / client` | Local sandbox (`tsc --noEmit`) | **PASS** | Exit code `0` across all 3 workspaces |
| 6 | Read-only SQLite DB + Backup check (`inspect_dbs.mjs`) | Copied live `server/data/restaurant.db*` and `production-backups/restaurant_pre_production_20261210_102331.db*` to temporary scratch dir; inspected via `node:sqlite` then deleted temp copy | **PASS** | Live DB: `39` tables, `WAL` mode, `integrity_check = ok`, `foreign_key_check = 0` errors; Backup matches 1:1 (`ok`, `0` FK errors) |
| 7 | `node_modules` DB scan + `.env*` scan | PowerShell recursive scan | **PASS** | `0` `.db*`/`.sqlite*` files inside `node_modules`; `0` `.env*` files in repo |
| 8 | Static XSS / SQLi / date-handling / artifact scan | PowerShell `Select-String` + `Get-ChildItem` | **PASS (Static)** | `0` `dangerouslySetInnerHTML`/`innerHTML`/`eval(` hits; `client/dist` has `sw.js` (`2,692 B`), `manifest.webmanifest` (`531 B`), `offline.html` (`2,373 B`), workbox bundle; `reports.service.ts`/`settings.routes.ts`/`admin-orders.routes.ts` still use UTC `substr/slice(0, 10)` |
| 9 | Real Browser PWA / Service Worker / Mobile Device E2E | Live Chrome/mobile browser | **NOT TESTED** | Offline tests executed only in `jsdom` + `fake-indexeddb` + mocked `fetch` |
| 10 | Supabase PostgreSQL 17 Migration & Runtime | Supabase Dev `jaaekqbtaogejedyzyje` / Local Docker PG 17 | **NOT TESTED / BLOCKED** | `0` tables in Supabase `rms` schema; prior DDL attempt failed on `ALTER ROLE rms_app` (fixed in SQL, unexecuted); Docker/PG17 not installed locally; backend has no `pg` adapter |
| 11 | Real Payment Gateway Integration (eSewa / Khalti / Bank) | Live merchant sandbox / webhooks | **NOT TESTED (Not Implemented)** | Current implementation is manual QR/transaction-reference + private evidence image upload verified manually by Owner/Admin |

**Automated Suite Summary (Isolated Runs `#1`, `#3`, `#4` Combined):**
- **Total Test Files:** `19` (`1` shared + `9` server + `9` client)
- **Total Tests:** **`59`** (`7` shared + `30` server + `22` client)
- **Passed:** **`59`**
- **Failed:** **`0`** (Note: `30/30` server tests fail with `connect EACCES` when run inside a network-restricted sandbox that blocks loopback sockets, and pass `30/30` when permitted loopback access.)
- **Skipped:** **`0`**

---

## 2. Detailed Test Breakdown by Workspace

### A. `@rms/shared` (`7/7` Passed — [permissions.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/shared/src/__tests__/permissions.test.ts))
- RBAC permissions: Waiter denial on financial/payment config/cash/online verification (`PASS`), Primary Owner & Owner protection from Admin (`PASS`), Chef assigned-order boundary (`PASS`).
- Billing math (`shared/src/billing.ts`): percentage discount + VAT + optional service charge (`PASS`), fixed discount cap (`PASS`), integer minor-unit IEEE-754 drift prevention (`PASS`), zero/large quantities (`PASS`).

### B. `@rms/server` (`30/30` Passed in Host Loopback Run)
- [auth.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/auth.test.ts) (`5/5` **PASS**): `scrypt` PIN hashing, health/public defaults, Owner PIN cookie login + RBAC audit/reports, Waiter blocked from audit/reports/Admin portal, disabled account block, shared kitchen active-chef PIN switch.
- [phase2-owner.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase2-owner.test.ts) (`3/3` **PASS**): settings/logo upload/RBAC, staff CRUD/Primary Owner protection, table CRUD/merge/separate + QR rotation.
- [phase3-menu-ordering.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase3-menu-ordering.test.ts) (`3/3` **PASS**): menu CRUD + safe image upload, customer ordering/server-side pricing/customizations, multi-customer session isolation + private Socket.IO rooms.
- [phase4-kitchen-waiter.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase4-kitchen-waiter.test.ts) (`3/3` **PASS**): chef assignment/manual transitions/rejection/concurrency locks, waiter serve/table actions, realtime updates across portals.
- [phase5-billing-payments.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase5-billing-payments.test.ts) (`3/3` **PASS**): individual bill + manual eSewa/Khalti + private evidence + receipts, combined table bills + double-billing block + cash confirmation, private payment notifications.
- [phase5-audit.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase5-audit.test.ts) (`2/2` **PASS**): full two-customer T5 E2E flow (`isolated sessions -> READY popups -> combined bill -> eSewa verification -> approval -> paid orders -> receipt`) and authorization/concurrency/immutable history checks.
- [phase6-reservations-feedback.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase6-reservations-feedback.test.ts) (`2/2` **PASS**): unauthenticated reservations + privacy/RBAC + concurrent double-booking prevention + check-in, `SERVED`-only feedback trigger + validation + analytics.
- [phase7-systems.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase7-systems.test.ts) (`4/4` **PASS**): manual inventory + immutable ledger + low-stock alerts, financial reports (`VOID` excluded), scoped notifications, customer cancel/modify requests + `financial_adjustments`.
- [phase8-offline-sync.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase8-offline-sync.test.ts) (`5/5` **PASS**): `menuVersion` tracking + customer order idempotency + cross-session guard, `MENU_PRICE_CHANGED`/`MENU_ITEM_UNAVAILABLE` conflicts, Kitchen/Waiter idempotency & version conflicts, inventory/reservation idempotency + `403 FINANCIAL_BLOCKED` guard.

### C. `@rms/client` (`22/22` Passed in `jsdom` + `fake-indexeddb`)
- [App.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/App.test.tsx) (`2/2` **PASS**), [AdminDashboard.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/AdminDashboard.test.tsx) (`2/2` **PASS**), [Phase3Ordering.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase3Ordering.test.tsx) (`2/2` **PASS**), [Phase4Portals.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase4Portals.test.tsx) (`2/2` **PASS**), [Phase5Billing.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase5Billing.test.tsx) (`2/2` **PASS**), [Phase5Audit.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase5Audit.test.tsx) (`2/2` **PASS**), [Phase6ReservationsFeedback.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase6ReservationsFeedback.test.tsx) (`3/3` **PASS**), [Phase7Systems.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase7Systems.test.tsx) (`3/3` **PASS**), [Phase8OfflinePwa.test.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/__tests__/Phase8OfflinePwa.test.tsx) (`4/4` **PASS** with `3` React `act(...)` warnings logged to stderr).

---

## 3. SQLite Live Database & Backup Inspection Summary (Read-Only)

- **Active SQLite Path:** [restaurant.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/data/restaurant.db) (`WAL` mode active with `-shm` and `-wal` files; verified **NOT** inside `node_modules`).
- **Pre-Production Backup Path:** [restaurant_pre_production_20261210_102331.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/production-backups/restaurant_pre_production_20261210_102331.db) (`WAL`/`SHM` present; matches live DB schema and row counts 1:1).
- **SQLite Integrity:** `PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check = 0` violations on both live copy and backup copy.
- **Schema Migrations Applied:** All `8` (`001_initial_schema` through `008_phase8_offline_sync`).
- **Live Data Snapshot (Non-Secret Counts):**
  - `roles`: `4` (`OWNER`, `ADMIN`, `CHEF`, `WAITER`)
  - `role_permissions`: `70` (`OWNER`: `27`, `ADMIN`: `26`, `CHEF`: `7`, `WAITER`: `10`)
  - `staff`: `2` (`1` active Primary Owner + `1` active Chef, both `scrypt$` hashed) — **`0` Waiters, `0` Admins**
  - `staff_sessions`: `5`
  - `restaurant_settings`: `1` (`restaurant_name = "Our Restaurant"`, `has_logo = 0`, `vat_percent = 13`, `service_charge_enabled = 0`, `default_language = "en"`, `menu_version = 1`)
  - `payment_configs`: `4` (`CASH`, `ESEWA`, `KHALTI`, `BANK_TRANSFER`) — **all 4 unconfigured** (`has_acct_name = 0`, `has_acct_num = 0`, `has_bank_name = 0`, `has_qr = 0`)
  - `restaurant_tables`: `1` (`table_qr_tokens`: `1`)
  - `reservations`: `1` (`reservation_status_history`: `2`, `reservation_table_assignments`: `1`)
  - `audit_logs`: `17`, `notifications`: `2`
  - `food_categories`: **`0`**, `menu_items`: **`0`**, `ingredients`: **`0`**, `orders`: `0`, `bills`: `0`, `payments`: `0`, `receipts`: `0`

---

## 4. Schema Count Reconciliation: SQLite (`39`) vs Supabase `rms` Target (`40`)

- **SQLite actual table count (`sqlite_master`):** **`39`** tables (`38` application/domain tables + `schema_migrations`).
- **PostgreSQL target migration (`001_initial_pg_schema.sql`):** **`40`** tables (`39` SQLite tables + **`1` additional table**).
- **Exact Table Difference (`inPgOnly`):** **`rms.daily_sequences`**.
  - **Explanation:** **Intentional PostgreSQL design addition.** SQLite generates daily codes (`ORD`, `BILL`, `PAY`, `RCP`, `RSV`, `REQ`, `ADJ`) by scanning `MAX/COUNT` inside single-writer `BEGIN IMMEDIATE` locks ([billing.service.ts:39](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts#L39), [reservation.service.ts:65-69](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L65-L69)). Under PostgreSQL `READ COMMITTED`, concurrent transactions would collide, so `rms.daily_sequences` (`prefix, biz_date, last_val, updated_at`) provides atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` sequence allocation.
  - **Note on Live Supabase State:** As verified in the prior audit, Supabase schema `rms` currently contains **`0` tables** (Stage 2 DDL has not yet succeeded/been applied, and the backend does not yet use PostgreSQL).
