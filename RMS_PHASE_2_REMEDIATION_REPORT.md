# RMS — Phase 2 Nepal Timezone, Financial Accuracy & Kitchen Concurrency Remediation Report

- **Project:** Smart Restaurant Management & Dine-In Ordering System (`@rms/shared`, `@rms/server`, `@rms/client`)
- **Workspace:** `C:\Users\Bipin\Desktop\resturanrt management system`
- **Completion Date:** 2026-12-10
- **Scope:** Phase 2 only — `Asia/Kathmandu` business-day standardization, VOID-bill financial exclusion & integer minor-unit dashboard consistency, host-independent reservation time conversion, and `BEGIN IMMEDIATE` + `expectedVersion` concurrency protection for `PATCH /api/kitchen/orders/:id/priority`.

---

## 1. Phase 1 Preflight Verification

Verified prior to editing that all Phase 1 deliverables remain intact:
- [server/src/config/env.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/config/env.ts): `isProduction` strict checks present.
- [server/src/app.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/app.ts): `createErrorHandler` and `clientDistPath` resolution present.
- [server/src/middleware/errorHandler.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/middleware/errorHandler.ts): present and active.
- [server/src/db/seed.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/db/seed.ts): bootstrap guard checking `!config.bootstrapOwnerUsername || !config.bootstrapOwnerPin` present.

---

## 2. Primary Owner Record Comparison (Read-Only, Secrets Redacted)

Compared read-only temporary copies of [server/data/restaurant.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/data/restaurant.db) (with active WAL/SHM frames) and [production-backups/restaurant_pre_production_20261210_102331.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/production-backups/restaurant_pre_production_20261210_102331.db):
- **Primary Owner Count:** `1` in live DB, `1` in backup DB.
- **Identity Parity (`ownerIdentityMatch = true`):** `id = 0c9c967a-ca0d-4235-b20a-d6b9844cdcd5`, `username = owner`, `full_name = Restaurant Owner`, `role = OWNER`, `is_primary_owner = 1`.
- **Active Status Parity (`activeStatusMatch = true`):** `is_active = 1` in both.
- **PIN Hash Equality (`pinHashEqual = true`):** Byte-for-byte identical `scrypt$` hash in live and backup databases *(hash value intentionally omitted)*.

---

## 3. Original Defects Verified

1. **UTC & Host-Local Date Handling:**
   - [reports.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts): used UTC calendar dates (`REPORTING_TIMEZONE_RULE`, `toISOString().slice(0, 10)`, `substr(..., 1, 10)`).
   - [settings.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts), [admin-orders.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/admin-orders.routes.ts), [order.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/order.service.ts), [billing.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts), [order-request.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/order-request.service.ts), and [feedback.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/feedback.service.ts) used UTC `toISOString().slice(0, 10)` / `substr(..., 1, 10)`.
   - [reservation.service.ts:50](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L50): used host-local `new Date(year, month - 1, day, hour, minute, 0, 0)`.
2. **VOID-Bill Revenue Leakage & Float Summation:**
   - [settings.routes.ts:91-98](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts#L91-L98) (`todayRevenue`, `receivedPayments`, `pendingPayments`) and [billing.service.ts:1240-1244](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts#L1240-L1244) (`getAdminPaymentSummary`) queried `FROM payments` without joining `bills` to exclude `b.status != 'VOID'`, and `settings.routes.ts` summed SQLite floats rather than integer minor units.
3. **Kitchen Priority Race Condition:**
   - `PATCH /api/kitchen/orders/:id/priority` ([kitchen.routes.ts:593-667](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L593-L667)) ran without `BEGIN IMMEDIATE` and ignored `expectedVersion`.

---

## 4. Files Created & Modified

- **Created:**
  - [server/src/utils/businessTime.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts)
  - [server/src/__tests__/phase2-nepal-financial-kitchen.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase2-nepal-financial-kitchen.test.ts)
  - [RMS_PHASE_2_REMEDIATION_REPORT.md](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/RMS_PHASE_2_REMEDIATION_REPORT.md)
- **Modified:**
  - [server/src/services/reports.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts)
  - [server/src/routes/settings.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts)
  - [server/src/routes/admin-orders.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/admin-orders.routes.ts)
  - [server/src/services/billing.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts)
  - [server/src/services/order.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/order.service.ts)
  - [server/src/services/order-request.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/order-request.service.ts)
  - [server/src/services/feedback.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/feedback.service.ts)
  - [server/src/services/reservation.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts)
  - [server/src/routes/kitchen.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts)
  - [server/src/middleware/errorHandler.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/middleware/errorHandler.ts)

---

## 5. Central Timezone Utility Design ([businessTime.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts))

- Explicit constant `BUSINESS_TIMEZONE = 'Asia/Kathmandu'` using built-in ICU `Intl.DateTimeFormat` (`en-CA` / `en-US`, `hourCycle: 'h23'`), zero external npm dependencies, and zero dependence on host OS/Node `TZ`.
- Strict `parseBusinessDateStrict()` rejects invalid calendar dates (e.g., `2026-02-30`, `2026-13-01`).
- `formatTimestampAsBusinessDate()` and `getCurrentBusinessDate()` / `getCurrentBusinessDateCode()` resolve UTC ISO timestamps cleanly to Nepal `YYYY-MM-DD` / `YYYYMMDD`.
- `parseNepalWallClockToUtcMs()` resolves explicit `Asia/Kathmandu` wall-clock dates & times to UTC milliseconds using IANA zone offset inspection.
- `getBusinessDayUtcRange(startDate, endDate)` computes half-open **`[startUtcIso, endUtcIso)`** intervals (`>= startUtcIso AND < endUtcIso`).
- Repository scan confirmed zero remaining `toISOString().slice(0, 10)`, `substr(..., 1, 10)`, or host-local `new Date(year, month, ...)` date calculations in non-test `server/src/**`.

---

## 6. Nepal Business-Day Boundary Test Results

Verified in [phase2-nepal-financial-kitchen.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase2-nepal-financial-kitchen.test.ts) under **both `TZ=UTC` and `TZ=America/New_York`**:
- Beginning of Nepal day `2026-12-10` = `2026-12-09T18:15:00.000Z` -> classified `2026-12-10`, inside `[startUtcIso, endUtcIso)`.
- Just before Nepal midnight `2026-12-10T18:14:59.999Z` -> classified `2026-12-10`, inside `[startUtcIso, endUtcIso)`.
- Exact Nepal midnight `2026-12-10T18:15:00.000Z` & `18:15:00.001Z` -> classified `2026-12-11`, excluded from `2026-12-10`.

---

## 7 & 8. Financial Calculation Changes & VOID Bill Exclusion

- **Consistent Revenue Definition:** Across `/api/admin/overview` (`todayRevenue` and `receivedPayments`), `/api/admin/reports/financial`, `/api/reports/summary`, and `/api/admin/payments/summary`:
  - Revenue equals the sum (in integer minor units via `toMinorUnits` / `fromMinorUnits`) of `payments.amount` where `payments.status = 'VERIFIED'` AND joined `bills.status != 'VOID'`, attributed to Nepal business dates via `COALESCE(payments.verified_at, payments.created_at)` within `[startUtcIso, endUtcIso)`.
  - Pending payments equal `payments.status IN ('PENDING', 'SUBMITTED_FOR_VERIFICATION')` on `bills.status != 'VOID'`.
  - Rejected payments and all payments tied to `VOID` bills are strictly excluded without altering VAT, service charge, discount, partial payment, or combined-bill rules.
  - Because bill rows and payment rows are queried separately (1:1 `payments JOIN bills`, never multiplying across `bill_orders`), bills with multiple orders or multiple payments never double-count.
- **Verified Parity in Tests:** Asserted `overview.todayRevenue === report.totalPaymentsReceived === summary.totalPaymentsReceived` (`100`) and `overview.receivedPayments === paymentSummary.totalPaymentsReceived` (`213`), while excluding a `113` `VERIFIED` payment on a `VOID` bill, `126` pending, and `50` rejected.

---

## 9. Reservation Timezone Changes

- [reservation.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts): `parseReservationStartMs()` now delegates to `parseNepalWallClockToUtcMs()`, interpreting `reservation_date` + `reservation_time` explicitly in `Asia/Kathmandu` regardless of server timezone and preserving displayed Nepal date/time strings without schema changes.
- `generateReservationNumber()` now uses Nepal `getCurrentBusinessDateCode()`.
- Tested `23:30` / `23:45` and `00:15` Nepal-midnight reservation conversions, invalid dates/times (`2026-02-30`, `24:00`, `12:60`), and cross-midnight table overlap detection under both `TZ=UTC` and `TZ=America/New_York`.

---

## 10. Kitchen Concurrency Implementation

- `PATCH /api/kitchen/orders/:id/priority` in [kitchen.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts):
  - Wrapped order lookup, authorization check (`canChefModifyOrder`), `expectedVersion` check, conditional atomic update (`UPDATE orders SET priority_rank = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`), `order_activity_logs` insert, and `offline_sync_records` idempotency recording inside `BEGIN IMMEDIATE; ... COMMIT;`.
  - Stale `expectedVersion` or concurrent update race returns `409` with structured `VERSION_MISMATCH` conflict payload (persisting `'CONFLICT'` in `offline_sync_records` if `clientMutationId` is present; otherwise rolling back cleanly).
  - Preserves existing `KitchenPrioritySchema` (compatible with callers omitting `expectedVersion`), RBAC rules (`OWNER`/`ADMIN` override, assigned `CHEF`, blocking `WAITER` & other chefs), and post-commit `emitOrderUpdated` Socket.IO emission.

---

## 11 & 12. Regression Tests, Typecheck & Build Results

| Check / Suite | Environment | Result | Exact Counts |
|---|---|---|---|
| `npm run typecheck` | Local sandbox (`tsc`) | **PASS** | Exit `0` (`shared`, `server`, `client`) |
| `npm run build` | Local sandbox (`tsc` + `vite build`) | **PASS** | Exit `0` (`shared`, `server/dist`, `client/dist` + PWA SW) |
| `npm run test --workspace=shared` | Local sandbox | **PASS** | `1` file, **`7/7` passed** (`0` failed, `0` skipped) |
| `npm run test --workspace=client` | Local sandbox (`jsdom` + `fake-indexeddb`) | **PASS** | `9` files, **`22/22` passed** (`0` failed, `0` skipped; `3` existing React `act(...)` warnings in `Phase8OfflinePwa.test.tsx`) |
| `npm run test --workspace=server` (`TZ=UTC`) | Host loopback (`BypassSandbox: true`, `:memory:` DB) | **PASS** | `11` files (`10` existing + `1` new Phase 2 suite), **`44/44` passed** (`0` failed, `0` skipped) |
| Phase 2 targeted suite (`TZ=America/New_York`) | Host loopback (`BypassSandbox: true`, `:memory:` DB) | **PASS** | `1` file, **`5/5` passed** (`0` failed, `0` skipped) |
| **Combined Post-Edit Suites (`TZ=UTC`)** | **All Workspaces** | **PASS** | **`21` test files, `73/73` passed, `0` failed, `0` skipped** |

---

## 13. Remaining Risks & Limitations (Out of Phase 2 Scope)

- Backend still operates on `node:sqlite`; Supabase Stage 2 schema execution, `pg` adapter migration (including PostgreSQL `[startUtc, endUtc)` SQL conversion and `pg_advisory_xact_lock`), and Supabase Storage integration belong to later phases.
- Live operational catalog (`menu_items`, `food_categories`, `payment_configs`, Waiter/Admin accounts) and real browser/mobile PWA E2E verification remain unpopulated/untested for later readiness phases.

---

## 14. Confirmation of Database & External System Preservation

- **SQLite (`server/data/restaurant.db`, `-shm`, `-wal`) and Backup (`production-backups/restaurant_pre_production_20261210_102331.db*`):** Confirmed completely untouched (`589,824` bytes, `12/10/2026 10:23:31 AM` — unchanged). No migrations, schema alterations, or operational data changes occurred.
- **Supabase (`jaaekqbtaogejedyzyje`):** Zero SQL queries, schema edits, or API mutations executed.

Stopped after Phase 2. Awaiting your review and approval before beginning Phase 3.
