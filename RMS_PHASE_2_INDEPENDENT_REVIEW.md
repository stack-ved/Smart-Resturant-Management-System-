# RMS — Phase 2 Independent Code Review Report (Read-Only)

- **Workspace:** `C:\Users\Bipin\Desktop\resturanrt management system`
- **Review Date:** 2026-12-10
- **Review Mode:** Strictly read-only inspection (zero source, test, SQLite/WAL/SHM, backup, or Supabase modifications).

---

## 1. Area-by-Area Review Summary

| # | Area Reviewed | Status | Primary File(s) |
|---|---|---|---|
| 1 | Centralized `Asia/Kathmandu` Time Utility | **PASS** | [businessTime.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts) |
| 2 | Financial Reporting & `VOID` Bill Exclusion | **PASS** | [settings.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts), [reports.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts), [billing.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts) |
| 3 | Reservation Timezone Conversion | **PASS** | [reservation.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts) |
| 4 | Kitchen Priority Concurrency | **NEEDS ATTENTION** | [kitchen.routes.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts), [types.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/shared/src/types.ts), [idempotency.service.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/idempotency.service.ts) |
| 5 | Phase 2 Regression Test Coverage | **NEEDS ATTENTION** | [phase2-nepal-financial-kitchen.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase2-nepal-financial-kitchen.test.ts) |

---

## 2. Detailed Technical Findings

### Area 1: `server/src/utils/businessTime.ts` — **PASS**
- **Verified Strengths:**
  - Explicitly pins `BUSINESS_TIMEZONE = 'Asia/Kathmandu'` via `Intl.DateTimeFormat` (`en-CA` & `en-US`, `hourCycle: 'h23'`) at [businessTime.ts:1-19](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts#L1-L19), eliminating host OS `TZ` dependence.
  - `parseBusinessDateStrict()` ([businessTime.ts:48-68](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts#L48-L68)) enforces `/^(\d{4})-(\d{2})-(\d{2})$/` and `Date.UTC` round-trip validation, rejecting invalid dates (`2026-02-30`, `2026-13-01`, etc.).
  - `parseNepalWallClockToUtcMs()` ([businessTime.ts:168-206](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts#L168-L206)) converts Nepal `HH:MM` / `HH:MM:SS` strings to UTC epoch milliseconds via IANA zone offset resolution with two-pass verification.
  - `getBusinessDayUtcRange()` ([businessTime.ts:212-234](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/utils/businessTime.ts#L212-L234)) constructs exact half-open `[startUtcIso, endUtcIso)` boundaries (`2026-12-09T18:15:00.000Z` to `2026-12-10T18:15:00.000Z` for `2026-12-10`).
- **Minor Observation (Non-Blocking):** `parseBusinessDateStrict()` permits years `< 100` where `Date.UTC` adds `1900` (unreachable in restaurant calendar inputs).

---

### Area 2: Financial Reporting & Dashboard Revenue — **PASS**
- **Verified Strengths:**
  - `/api/admin/overview` ([settings.routes.ts:65-157](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts#L65-L157)) now queries `payments p JOIN bills b ON b.id = p.bill_id WHERE b.status != 'VOID'`, filters `todayRevenue` by Nepal `[startUtcIso, endUtcIso)` on `COALESCE(p.verified_at, p.created_at)`, and sums in integer minor units (`toMinorUnits` / `fromMinorUnits`).
  - `getAdminPaymentSummary()` ([billing.service.ts:1240-1295](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/billing.service.ts#L1240-L1295)) likewise excludes `VOID` bills (`JOIN bills b ON b.id = p.bill_id WHERE b.status != 'VOID'`).
  - `getFinancialReport()` ([reports.service.ts:98-376](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts#L98-L376)) uses half-open Nepal `[startUtcIso, endUtcIso)` bounds across bills, payments, orders, and adjustments, queries bills and `1:1` bill-joined payments separately (preventing combined-order row multiplication), formats `dailySeries` keys via `formatTimestampAsBusinessDate()`, and matches `/api/admin/overview` (`todayRevenue`) and `/api/reports/summary` (`totalPaymentsReceived`) 1:1.
- **Minor Observation (Non-Blocking):** In [reports.service.ts:130-142](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts#L130-L142), `verifiedByBillRows` runs SQLite floating-point `SUM(amount)` before passing into `toMinorUnits()` (unlike [reports.service.ts:264-267](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reports.service.ts#L264-L267) and [settings.routes.ts:112](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/settings.routes.ts#L112) which convert per row first).

---

### Area 3: Reservation Conversion — **PASS**
- **Verified Strengths:**
  - `parseReservationStartMs()` ([reservation.service.ts:42-53](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L42-L53)) validates strict `YYYY-MM-DD` / `HH:MM` format and delegates directly to `parseNepalWallClockToUtcMs()`, completely eliminating host-local `new Date(year, month - 1, ...)`.
  - `checkTableOverlap()` ([reservation.service.ts:310-350](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L310-L350)) and `getUpcomingReservationsByTable()` ([reservation.service.ts:1367-1378](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L1367-L1378)) compare UTC epoch milliseconds of Nepal slots cleanly across midnight without altering displayed Nepal `reservationDate`/`reservationTime` strings or DB schema.
  - `generateReservationNumber()` ([reservation.service.ts:55-63](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/reservation.service.ts#L55-L63)) uses `getCurrentBusinessDateCode()`.

---

### Area 4: Kitchen Concurrency (`PATCH /api/kitchen/orders/:id/priority`) — **NEEDS ATTENTION**
- **Verified Strengths:**
  - Lookup ([kitchen.routes.ts:626](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L626)), `canChefModifyOrder` check (`634`), `expectedVersion` check (`642-693`), conditional atomic `UPDATE orders SET priority_rank = ?, version = version + 1 ... WHERE id = ? AND version = ?` (`695-708`), `order_activity_logs` insert (`710-721`), and `recordIdempotentMutation` (`670, 725`) all execute inside `BEGIN IMMEDIATE; ... COMMIT;` (`624-746`).
  - Stale `expectedVersion` returns `409` with structured `VERSION_MISMATCH` conflict details and rolls back (or commits `'CONFLICT'` in `offline_sync_records` if `clientMutationId` is supplied); Socket.IO `emitOrderUpdated` executes strictly post-commit (`748`).
- **Findings Requiring Attention:**
  1. **`expectedVersion` Remains Optional in Schema ([shared/src/types.ts:587](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/shared/src/types.ts#L587)):** Because `expectedVersion` is `.optional()`, `KitchenPortalPage.tsx` enforces optimistic locking, **but** any API caller omitting `expectedVersion` bypasses stale-state rejection at [kitchen.routes.ts:643](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L643) and overwrites a newer `priorityRank` (while still safely incrementing `version`). Retained for compatibility with existing test `phase4-kitchen-waiter.test.ts:120`.
  2. **Idempotency Pre-Check Outside Transaction & `CONFLICT` Replay ([kitchen.routes.ts:607](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/routes/kitchen.routes.ts#L607), [idempotency.service.ts:46](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/services/idempotency.service.ts#L46)):** `lookupIdempotentResponse` runs before `BEGIN IMMEDIATE` (safe in single-process synchronous `node:sqlite`, but must move inside serialized locks in PostgreSQL Stage 3/4 via `pg_advisory_xact_lock`), and `lookupIdempotentResponse` ignores `status = 'CONFLICT'` rows (`status !== 'APPLIED'`), causing a retry with a conflicted `clientMutationId` to re-run validation rather than immediately returning the cached `409` conflict.
  3. **No Status Guard on Terminal Orders:** Priority updates are permitted even on `COMPLETED`, `CANCELLED`, or `REJECTED` orders (unchanged from prior behavior).

---

### Area 5: Regression Coverage ([phase2-nepal-financial-kitchen.test.ts](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/src/__tests__/phase2-nepal-financial-kitchen.test.ts)) — **NEEDS ATTENTION**
- **Verified Passing Coverage:** Verified `5/5` tests pass under both `TZ=UTC` and `TZ=America/New_York` (as part of `44/44` server, `7/7` shared, `22/22` client), covering `[startUtcIso, endUtcIso)` Nepal midnight bounds, invalid reservation dates/times, cross-midnight reservation overlap, `VOID` bill / pending / rejected / partial / combined-bill revenue parity, and `PATCH /priority` RBAC + concurrent `[200, 409]` serialization + Socket.IO emission.
- **Untested Cases Identified:**
  1. `PATCH /api/kitchen/orders/:id/priority` with **`clientMutationId`** (`APPLIED` duplicate replay and `CONFLICT` persistence on stale `expectedVersion`), `404` non-existent order, and omitted `expectedVersion` in the Phase 2 test file.
  2. Nepal midnight boundary integration tests for **`WEEKLY`**, **`MONTHLY`**, **`YEARLY`**, **`CUSTOM`**, **`dailySeries`** grouping, and **`financial_adjustments`** in `getFinancialReport()`.
  3. Nepal midnight boundary tests for the sibling updated functions: `admin-orders.routes.ts` (`completedTodayCount`), `order.service.ts` (`listStaffOrders` `date`), `billing.service.ts` (`listAdminPayments` `date`), `feedback.service.ts` (`fromDate`/`toDate`), `reservation.service.ts` (`getUpcomingReservationsByTable`), and daily code prefixes (`ORD-`, `BILL-`, `PAY-`, `RCP-`, `RSV-`, `REQ-`).
  4. Invalid date string `400` error handling through live routes (`GET /api/admin/payments?date=bad`, `GET /api/admin/orders?date=bad`, `GET /api/admin/feedback?fromDate=bad`).

---

## 3. Approval & Production Deployment Risk Verdict

- **Phase 2 Approval Recommendation:** **APPROVED (with non-blocking follow-up notes).** All Phase 2 engineering objectives (centralized `Asia/Kathmandu` `[startUtc, endUtc)` boundaries, `VOID`-bill exclusion & financial parity across dashboard/reports/payment summary, host-TZ-independent reservation parsing, and `BEGIN IMMEDIATE` + `expectedVersion` protection on kitchen priority) are verified implemented cleanly without breaking existing functionality. Adding the missing regression tests in Area 5 and deciding later whether to make `expectedVersion` mandatory on `PATCH /priority` (updating legacy callers) are recommended hardening follow-ups.
- **Remaining Production Deployment Risk:** **HIGH — Overall system remains `NOT READY FOR REAL RESTAURANT OPERATIONS`** until post-Phase-2 work is completed: Supabase PostgreSQL 17 DDL execution & `pg` adapter migration (`0` tables currently in Supabase `rms`), populating live menu/tables/payment QR/Waiter accounts (`0` categories/items in `restaurant.db`), real-device browser PWA offline verification, real eSewa/Khalti verification clarity/config, and production hosting/HTTPS/automated backups.

---

## 4. Non-Modification Confirmation

- **Confirmed:** Zero application source files, test files, dependencies, SQLite database files ([restaurant.db](file:///c:/Users/Bipin/Desktop/resturanrt%20management%20system/server/data/restaurant.db), `-shm`, `-wal` unchanged at `589,824` bytes / `12/10/2026 10:23:31 AM`), pre-production backups (`production-backups/restaurant_pre_production_20261210_102331.db*`), or Supabase objects were modified during this review.
