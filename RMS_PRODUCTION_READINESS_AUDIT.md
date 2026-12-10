# RMS — Complete Production Readiness & Handover Audit

- **Project:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Workspace:** `C:\Users\Bipin\Desktop\resturanrt management system`
- **Target Deployment Context:** Real single-restaurant daily operations (and planned Supabase PostgreSQL 17 migration `jaaekqbtaogejedyzyje`)
- **Audit Date:** 2026-12-10
- **Strict Read-Only Notice:** No source files, dependencies, configurations, SQLite/WAL files, backups, or Supabase database objects were modified during this audit.

---

## 1. Executive Summary

The Smart Restaurant Management System exhibits a strong, modular TypeScript architecture across `@rms/shared`, `@rms/server` (Express + Socket.IO + `node:sqlite`), and `@rms/client` (React 19 + Vite PWA + Dexie IndexedDB), with **`59/59` automated unit and integration tests passing** (`shared`: `7`, `server`: `30` on host loopback, `client`: `22`) and zero TypeScript compilation errors.

However, **the application cannot safely be handed over to a real restaurant for daily operations in its current state.** Multiple **critical deployment, configuration, timezone, concurrency, data-readiness, and payment-integration gaps** exist: the live production SPA static path in [app.ts:153](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts#L153) points to the wrong directory (`../../client/dist` instead of `../../../client/dist`), hardcoded development secrets and default PIN `'1234'` remain active even when `NODE_ENV=production` ([env.ts:41-49](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts#L41-L49)), financial reports and reservation date parsing use UTC/host-local time instead of `Asia/Kathmandu` and dashboard `todayRevenue` includes `VOID`-bill payments ([reports.service.ts:23-24](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts#L23-L24), [settings.routes.ts:94](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts#L94)), `PATCH /api/kitchen/orders/:id/priority` lacks transaction and optimistic lock protection ([kitchen.routes.ts:593-667](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L593-L667)), the Supabase PostgreSQL migration is unapplied (`0` tables in `rms`, backend still coupled to `node:sqlite`), live menu/payment/staff operational data is unpopulated (`0` categories, `0` items, unconfigured eSewa/Khalti/Bank details), and PWA/offline flows have not been verified in a real browser or mobile device.

---

## 2. Overall Readiness Decision

> **Final Decision: `NOT READY FOR REAL RESTAURANT OPERATIONS`**

**Evidence Basis:**
1. Built Express production server fails to locate `client/dist` due to wrong relative path (`server/client/dist` vs `client/dist`).
2. Zero `.env` / production configuration, no fail-fast secret enforcement for `QR_SECRET` or bootstrap PIN `'1234'`, and raw internal 500 error exposure in [app.ts:166](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts#L166).
3. Financial reporting, `todayRevenue`, kitchen daily stats, and reservation slot times fail Nepal timezone (`Asia/Kathmandu`) accuracy on UTC cloud servers, and `todayRevenue` does not exclude `VOID` bills.
4. `server/data/restaurant.db` contains `0` menu items, `0` categories, `1` table, unconfigured payment QR/account details, `0` Waiters, and default `"Our Restaurant"` branding.
5. Planned Supabase PostgreSQL 17 backend is not executed (`0` tables in `rms`) and not yet integrated into `@rms/server` (`pg` not installed).
6. eSewa/Khalti are manual screenshot/reference verification flows (not live merchant APIs), and offline PWA/Service Worker behavior has never been tested on real browsers/phones.

---

## 3. Exact Tests Performed & Automated Test Results

Full logs and suite breakdowns are documented in [RMS_PRODUCTION_TEST_RESULTS.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/RMS_PRODUCTION_TEST_RESULTS.md).

| Area | Classification | Evidence |
|---|---|---|
| Shared package unit tests (`@rms/shared`) | **PASS** | `7/7` passed (`permissions.test.ts` — RBAC + minor-unit billing math) |
| Server integration tests (`@rms/server`) | **PASS** *(Host Loopback)* / **BLOCKED** *(Sandbox)* | `30/30` passed across `9` suites against `:memory:` SQLite on host (`BypassSandbox: true`); inside network-restricted sandbox failed `30/30` with `connect EACCES 127.0.0.1` |
| Client UI & offline tests (`@rms/client`) | **PASS** *(w/ `act` warnings)* | `22/22` passed across `9` suites (`jsdom` + `fake-indexeddb` + mocked `fetch`; `3` React `act(...)` stderr warnings in `Phase8OfflinePwa.test.tsx`) |
| TypeScript compilation (`typecheck`) | **PASS** | `0` errors across `@rms/shared`, `@rms/server`, `@rms/client` |
| Real Chrome / Mobile PWA E2E | **NOT TESTED** | No real browser/device execution performed |
| PostgreSQL 17 / Supabase runtime tests | **NOT TESTED** | Local Docker/PG17 unavailable; live Supabase untouched |

---

## 4. Environment & Architecture Audit

| Check | Classification | Findings |
|---|---|---|
| Runtime & versions | **PASS** | Node.js `v24.19.0` (built-in `node:sqlite`), npm `11.17.0`, TypeScript `^5.8.2`, Express `^4.21.2`, React `^19.0.0`, Vite `^6.2.2`, Dexie `^4.0.11`, Socket.IO `^4.8.1` |
| SQLite path vs `node_modules` | **PASS** | [env.ts:29-32](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts#L29-L32) resolves `dbPath` to `server/data/restaurant.db` (outside `node_modules`). Recursive scan confirmed `0` `.db*` or `.sqlite*` files inside `node_modules`. *(If ever placed in `node_modules`, `npm install`/`ci` or lockfile updates would wipe live restaurant data.)* |
| Env vars & unsafe defaults | **FAIL** | `0` `.env*` files exist. [env.ts:41-49](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts#L41-L49) silently falls back to hardcoded `QR_SECRET`, `BOOTSTRAP_OWNER_PIN = '1234'`, `BOOTSTRAP_OWNER_USERNAME = 'owner'`, and `CLIENT_ORIGIN = 'http://localhost:5173'` even in `production`. |
| Production SPA static serving | **FAIL** | [app.ts:153](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts#L153) sets `path.resolve(__dirname, '../../client/dist')`, which resolves to `server/client/dist` instead of `<root>/client/dist` (`../../../client/dist`). |
| Build outputs (`dist/`) | **PARTIAL** | `shared/dist`, `server/dist`, `client/dist` exist (including `sw.js` & `manifest.webmanifest`), though [app.ts:153](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts#L153) misses `<root>/client/dist`. |

---

## 5. Critical Real-World Restaurant Workflow Audit

### Customer Workflow (`PARTIAL` — Verified in `:memory:` / `jsdom` tests only; Live Data Empty)
- **QR Scan, Menu, Customizations, Cart, Order Submit, Progress & Cancel/Modify Requests:** Verified working via server tests (`phase3-menu-ordering.test.ts`, `phase7-systems.test.ts`) and `jsdom` client tests (`Phase3Ordering.test.tsx`, `Phase7Systems.test.tsx`) (`PASS` in tests).
- **Live Restaurant Blocker (`FAIL`):** `server/data/restaurant.db` has `0` food categories, `0` menu items, and only `1` table (`table_qr_tokens = 1`). Customers scanning right now see an empty menu.

### Chef Workflow (`PARTIAL` — Priority Concurrency Defect)
- **Kitchen Kanban, Claim/Accept, Manual Transitions, Reject, Request Review, Realtime Sync:** Verified working (`phase4-kitchen-waiter.test.ts` `3/3`, `Phase4Portals.test.tsx` `2/2`).
- **Concurrency & Transaction Gap (`FAIL`):** `PATCH /api/kitchen/orders/:id/priority` in [kitchen.routes.ts:593-667](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L593-L667) runs outside `BEGIN IMMEDIATE` and ignores `expectedVersion`, risking lost priority/version updates under concurrent edits.

### Waiter Workflow (`PASS` in isolated tests; `0` live Waiter accounts)
- **Tables, Orders, Serving Attribution, Checkout Request & RBAC Denial on Financials:** Verified in `phase4-kitchen-waiter.test.ts`, `auth.test.ts`, `permissions.test.ts` (`PASS` in tests). Note: `server/data/restaurant.db` currently has `0` WAITER staff accounts configured.

### Owner / Admin Workflow (`PARTIAL` — Timezone & Dashboard Revenue Bugs)
- **Existing Owner Login & Staff/RBAC/Audit Logs:** Primary Owner exists in live DB with `scrypt$` hash; RBAC/Primary Owner protections verified in `auth.test.ts` & `phase2-owner.test.ts` (`PASS` in tests).
- **Reports & Overview Metric Defects (`FAIL`):**
  - [reports.service.ts:23-24](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts#L23-L24) uses UTC dates (`REPORTING_TIMEZONE_RULE`), shifting Nepal (`UTC+05:45`) late-night/early-morning sales into the wrong business day.
  - [settings.routes.ts:62,94](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts#L62-L94) computes `todayRevenue` using UTC date AND does **not** exclude `VOID` bills (`SUM(CASE WHEN status = 'VERIFIED' ...)` without joining `bills WHERE status <> 'VOID'`), contradicting financial reports.
  - [admin-orders.routes.ts:185,194](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/admin-orders.routes.ts#L185-L194) and [order.service.ts:230](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/order.service.ts#L230) filter by UTC date prefix.
  - [reservation.service.ts:50](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L50) uses host-local `new Date(year, month-1, day, hour, minute)`, misaligning reservations if hosted on a UTC server.

### Billing & Payments (`PARTIAL` — Simulated/Manual Digital Flows Only)
- **Bill Generation, Combined Bills, Discounts, VAT, Optional Service Charge, Cash Confirmation, Receipts, Financial Adjustments:** Verified accurate with integer minor units in `shared` & `phase5-billing-payments.test.ts` + `phase5-audit.test.ts` (`PASS` in isolated tests).
- **eSewa, Khalti & Bank Transfer (`PARTIAL` — Manual Only, `NOT TESTED` against Real Providers):** Verified in code ([billing.service.ts:675-810](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts#L675-L810)) that eSewa/Khalti/Bank are **manual QR/transaction-reference + screenshot evidence submissions** requiring manual Owner/Admin approval (`verifyOnlinePayment`). There is **no real eSewa/Khalti API, merchant signature, or webhook verification**, and all 4 `payment_configs` rows in live SQLite currently have empty account/QR fields.

---

## 6. Database Integrity & SQLite–PostgreSQL Schema Audit

| Check | Classification | Findings |
|---|---|---|
| Live SQLite integrity & FKs | **PASS** | [restaurant.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/data/restaurant.db): `WAL` mode, `integrity_check = ok`, `foreign_key_check = 0`, `8/8` migrations applied. |
| Pre-production backup integrity | **PASS** | [restaurant_pre_production_20261210_102331.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/production-backups/restaurant_pre_production_20261210_102331.db) matches live counts 1:1 (`integrity_check = ok`, `0` FK errors). |
| Table count reconciliation (`39` vs `40`) | **PASS** | SQLite has **`39`** tables (`38` app + `schema_migrations`). [001_initial_pg_schema.sql](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/db/migrations_pg/001_initial_pg_schema.sql) has **`40`** tables (`39` + `rms.daily_sequences`). Adding `daily_sequences` is intentional for atomic PostgreSQL reference allocation. |
| Supabase `rms` live state & app adapter | **FAIL / NOT TESTED** | Live Supabase `rms` still has `0` tables; Stage 2 DDL + [002_verify_stage_2_schema.sql](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/db/migrations_pg/002_verify_stage_2_schema.sql) await execution; `@rms/server` still runs solely on `node:sqlite`. |

---

## 7. Security Findings

| Severity | Finding & Location | Classification |
|---|---|---|
| **Critical** | **Hardcoded fallback `QR_SECRET` & default PIN `'1234'`** in [env.ts:41-49](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts#L41-L49) with no startup abort when `NODE_ENV=production` | **FAIL** |
| **High** | **Internal error message leakage** in global error handler (`res.status(500).json({ error: message })`) at [app.ts:165-168](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts#L165-L168) | **FAIL** |
| **High** | **Unenforced Supabase PostgreSQL RLS/Schema in Runtime** — Stage 2 PostgreSQL schema (`rms` + `rms_app` `NOBYPASSRLS`) is unexecuted and server still runs local SQLite; single-secret `CLIENT_ORIGIN` CORS string defaults to `http://localhost:5173` ([env.ts:38](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts#L38)) | **FAIL** |
| **Medium** | **Missing TX & `expectedVersion` on Kitchen Priority** at [kitchen.routes.ts:593-667](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L593-L667) | **FAIL** |
| **Medium** | **In-memory rate limiting** ([rateLimit.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/middleware/rateLimit.ts)) resets on server restart and does not share state across instances | **PARTIAL** |
| **Medium** | **Bearer header fallback alongside `HttpOnly` cookie** ([auth.ts:52-56](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/middleware/auth.ts#L52-L56)) + customer session tokens in `localStorage` ([syncEngine.ts:160](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/lib/syncEngine.ts#L160)) require strict XSS/CSP discipline | **PARTIAL** |
| **Low / Verified Controls** | `scrypt` (`N=16384,r=8,p=1`) PIN hashing + `timingSafeEqual` ([pin.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/security/pin.ts)); `HttpOnly` + `SameSite=Lax` + `secure` in prod cookies ([auth.routes.ts:142-148](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/auth.routes.ts#L142-L148)); magic-byte PNG/JPEG/WebP upload validation + private evidence isolation behind `/api/evidence/:filename` ([upload.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/security/upload.ts), [billing.routes.ts:217-276](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/billing.routes.ts#L217-L276)); parameterized SQL (`0` user-string SQL concatenation); `0` XSS DOM sinks | **PASS** |

---

## 8. Offline & Synchronization Audit

| Check | Classification | Verification Evidence |
|---|---|---|
| Service Worker build & PWA manifest | **PASS (Build)** / **NOT TESTED (Browser)** | [vite.config.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/vite.config.ts) (`registerType: 'autoUpdate'`, `NetworkOnly` for `/api/*`, `/socket.io/*`, `/uploads/*evidence*`), [main.tsx](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/main.tsx) (`registerSW`), built assets `client/dist/sw.js` & `manifest.webmanifest` exist. Not verified in live Chrome/mobile offline mode. |
| IndexedDB persistence & queue | **PASS (Mocked `jsdom`)** | [offlineDb.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/lib/offlineDb.ts) (Dexie v2, `menuSnapshots`, `customerCarts`, `syncOutbox` w/ `&clientMutationId`). Verified in `Phase8OfflinePwa.test.tsx` (`fake-indexeddb`). |
| Offline menu, cart & order queueing | **PASS (Mocked `jsdom`)** | Verified cached menu snapshot, cart isolation per table QR/session, and `QUEUED` outbox state (`Phase8OfflinePwa.test.tsx`). |
| Financial operations blocked offline | **PASS** | Enforced client-side in [syncEngine.ts:14-20,86-90](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/lib/syncEngine.ts#L14-L20) (`BLOCKED_FINANCIAL_OPERATIONS`) and server-side `/api/sync/financial-blocked` (`403 FINANCIAL_BLOCKED`), verified in `phase8-offline-sync.test.ts` & `Phase8OfflinePwa.test.tsx`. |
| Reconnection sync, idempotency, conflict resolution & auth revalidation | **PARTIAL** | Server tests verify idempotency (`clientMutationId`), cross-session guard, `MENU_PRICE_CHANGED`, `MENU_ITEM_UNAVAILABLE`, `VERSION_MISMATCH`, and `401/403 -> AUTH_REVOKED` conflict handling ([syncEngine.ts:366-404](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/client/src/lib/syncEngine.ts#L366-L404)). *Remaining risks:* real browser background sync & Postgres concurrency protocol (`pg_advisory_xact_lock` + `SAVEPOINT`) are not yet tested/implemented. |

---

## 9. Deployment Readiness Assessment

| Requirement | Classification | Findings |
|---|---|---|
| Production hosting & manifests | **FAIL** | No `Dockerfile`, `render.yaml`, process manager config, or `.env.example` exists. |
| HTTPS, custom domain & CORS | **FAIL / NOT TESTED** | No domain/TLS config in repo; `CLIENT_ORIGIN` accepts only a single string defaulting to `http://localhost:5173`. |
| Persistent database & file storage | **FAIL** | SQLite DB (`server/data`), public uploads (`server/uploads`), and payment evidence (`server/private_evidence`) are local disk paths incompatible with ephemeral cloud containers unless persistent disks or Supabase PostgreSQL + Supabase Storage (`rms-public`/`rms-private`) are wired in. |
| Automated backups & disaster recovery | **PARTIAL** | One manual backup exists (`production-backups/`); no automated backup job, retention policy, or tested restore drill. |
| Logging, monitoring & alerting | **FAIL** | Only basic `console.log` startup message and `GET /api/health`; no structured logging, error tracking, metrics, or alerting. |
| Nepal timezone (`Asia/Kathmandu`) | **FAIL** | Reports, dashboard revenue, daily workload, order date filters, and reservation timestamps use UTC or host-local time. |
| Concurrency & real device PWA QA | **NOT TESTED** | No load test, no multi-user browser QA, no iOS/Android PWA install verification. |

---

## 10. Critical Blockers & Priority Fix Order

### Blockers Preventing Handover
1. **[Critical] Production SPA path mismatch** ([app.ts:153](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts#L153)) breaks serving built frontend from Node server.
2. **[Critical] Unsafe production env fallbacks** ([env.ts:41-49](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts#L41-L49)) allow default `QR_SECRET` and PIN `'1234'` in production.
3. **[Critical] Unapplied database migration & ephemeral storage risk** — Supabase PG `rms` schema has `0` tables, `node:sqlite` still powers backend, and uploads live on local disk.
4. **[Critical] Empty operational setup data** — `0` menu items/categories, unconfigured payment QR/accounts, `1` table, `0` Waiters.
5. **[High] Financial & timezone inaccuracies** — UTC reporting & `todayRevenue` missing `VOID`-bill exclusion (`settings.routes.ts:94`), plus host-local reservation time parsing (`reservation.service.ts:50`).
6. **[High] Unprotected kitchen priority mutation** (`kitchen.routes.ts:593-667`) + raw `500` error leakage (`app.ts:166`).

### Recommended Fix Order
1. **Fix Stage 2 & Complete Database/Storage Cutover (Stages 2–5):** Execute preflight + `001_initial_pg_schema.sql` & `002_verify_stage_2_schema.sql` on Supabase (`jaaekqbtaogejedyzyje`), implement `pg` adapter (`pg_advisory_xact_lock` + `SAVEPOINT`), migrate bootstrap Owner/roles/settings/payments, and wire Supabase Storage (`rms-public` / `rms-private`).
2. **Fix Critical Server Bugs:** Correct `clientDistPath` (`../../../client/dist`), require `QR_SECRET` & `CLIENT_ORIGIN` in `NODE_ENV=production` (fail fast if missing or default), sanitize 500 error responses, and wrap `PATCH /api/kitchen/orders/:id/priority` in transaction + `expectedVersion` check.
3. **Fix Nepal Timezone & `todayRevenue`:** Standardize business-day `[startUtc, endUtc)` in `Asia/Kathmandu` across `reports.service.ts`, `settings.routes.ts` (excluding `VOID` bills), `admin-orders.routes.ts`, `order.service.ts`, `billing.service.ts`, `feedback.service.ts`, and `reservation.service.ts`.
4. **Configure Live Restaurant Data & Staff:** Set restaurant name/logo/VAT/service charge, add tables & print QR codes, add full menu categories/items/images, configure eSewa/Khalti/Bank QR + account details (or clarify manual vs gateway verification to staff), create Admin/Chef/Waiter accounts, and **rotate the Owner PIN** if using default `'1234'`.
5. **Production Infrastructure & Real-Device QA:** Configure HTTPS hosting, `.env` secrets, automated daily DB backups + restore test, structured monitoring, and manual end-to-end QA on real phones/tablets (including PWA install & offline airplane-mode tests), plus fix React `act(...)` warnings in `Phase8OfflinePwa.test.tsx`.

---

## 11. Step-by-Step Production Handover Checklist

1. [ ] Execute and pass Stage 2 PostgreSQL schema + 16 verification checks + PG 17 test suite (or verify persistent volume if staying on SQLite temporarily).
2. [ ] Fix `clientDistPath`, production env secret fail-fast checks, 500 error sanitization, `PATCH /kitchen/orders/:id/priority` locking, and `Asia/Kathmandu` + `VOID`-bill revenue fixes.
3. [ ] Re-run `npm run typecheck`, `npm run build`, and `npm run test` with zero failures.
4. [ ] Configure HTTPS domain, production env vars, persistent storage/buckets, automated backups (tested restore), and health monitoring.
5. [ ] Populate live restaurant profile, tables/QRs, menu catalog, staff PINs (Owner PIN rotated, Waiter/Chef accounts created), and eSewa/Khalti/Bank QR configs.
6. [ ] Complete real-device E2E rehearsal (Customer QR → Kitchen → Waiter → Billing/Receipt → Reports → Offline reconnect sync).
7. [ ] Archive pre-cutover backup and obtain formal Owner sign-off before opening to diners.
