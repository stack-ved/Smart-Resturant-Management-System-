# RMS — Stage 2 Unresolved Issues & Assumptions Register (Consolidated)

- **Target Project:** `jaaekqbtaogejedyzyje` (`resturant`, PostgreSQL 17.12, schema `rms`)
- **Status:** Stage 2 Corrected Package Complete (Unexecuted; SQLite & App Source Untouched)

---

## 1. Previously Open Items Now Confirmed & Settled (Closed)

The following owner decisions and live platform configurations are **confirmed final** and removed from the unresolved queue:
- **Hosting & Pooler:** Render Free for dev/demo hosting; Supavisor Session Mode (`aws-1-ap-northeast-1.pooler.supabase.com:5432`, database `postgres`, admin/migration username `postgres.jaaekqbtaogejedyzyje`, runtime `rms_app.jaaekqbtaogejedyzyje`).
- **Media Storage:** Supabase Storage (`rms-public` public bucket + `rms-private` private bucket proxied by authenticated Express `/api/evidence/:filename`).
- **Schema Exposure & Lints:** `rms` excluded from Data API *Exposed schemas*; automatic exposure disabled; `public.rls_auto_enable()` `EXECUTE` revoked from `PUBLIC`, `anon`, `authenticated`, and `service_role`.
- **Bootstrap Data Preservation:** Existing SQLite bootstrap records (`1` Primary Owner + existing `pin_hash`, `4` roles, `70` role permissions, `1` `restaurant_settings`, `4` `payment_configs`) will be migrated verbatim in a later execution stage; `0` operational customer/order/financial records exist to migrate.
- **Reservation Buffer Retroactivity:** Updating `reservation_slot_buffer_minutes` keeps previously approved `reservation_table_assignments.slot_range` unchanged; only new bookings, explicit reassignments, or explicit administrative detail updates use the new buffer.

---

## 2. Remaining Pre-Execution & Operational Unresolved Items

1. **`rms_app` Out-of-Band Password & Render Secret Configuration (`OWNER / OPERATOR ACTION`):**
   - `001_initial_pg_schema.sql` converts `rms_app` to `LOGIN NOBYPASSRLS` without embedding a password. After executing Stage 2 DDL as `postgres`, operator must run `ALTER ROLE rms_app WITH PASSWORD '<generated-secret>';` out-of-band and store `DATABASE_URL` (pointing to `rms_app.jaaekqbtaogejedyzyje@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres?sslmode=require`) plus `SUPABASE_SERVICE_ROLE_KEY` exclusively in Render environment variables.
2. **Pre-Migration SQLite WAL Checkpoint & Parity Check (`EXECUTION STEP`):**
   - `server/data/restaurant.db-wal` currently holds `205` pending WAL frames (`ckptSeq = 0`). Before exporting bootstrap data in the migration stage, stop any Node process, run `PRAGMA wal_checkpoint(TRUNCATE);`, validate all UUID fields (`staff.id`), import into `rms.*` inside a single `postgres` transaction, and verify exact non-secret parity.
3. **Production Supabase Plan & Render Hosting Upgrade Before Live Restaurant Cutover (`OWNER DECISION FOR FUTURE PRODUCTION`):**
   - `jaaekqbtaogejedyzyje` is on Supabase `free` (no automated daily backups, no PITR, 7-day auto-pause, `max_connections = 60`), and hosting is Render Free (cold-start spin-down interrupts idle WebSocket connections). Suitable for Dev/Demo; upgrading to paid tiers (Pro + PITR + always-on Node compute) is required before live restaurant production.
4. **Render Network Latency (`Asia/Kathmandu` → `ap-northeast-1`):**
   - Real-world round-trip POS latency and Socket.IO responsiveness under Render Free + Tokyo Supabase remain unmeasured until Stage 4/5 staging deployment.

---

## 3. Stage 3/4 Application Code Refactor Requirements (Pending Implementation)

1. **Async Driver & Express 4 `asyncHandler` (`23` Server Files, `~402` Call Sites):**
   - Convert `node:sqlite` → `pg` `Pool` (`max: 10–15`), apply `pg` type normalizers (decimal-string minor-unit money parsing, `TIMESTAMPTZ` `.toISOString()`, custom OID `1082` `DATE` parser, `JSONB` helper, `Boolean(...)`), `ON CONFLICT DO NOTHING`, and `rowCount === 0`.
2. **All 34 Transactions + `/priority` + `financial_adjustments` Two-Step Settlement (`order-request.service.ts:1036, 1058, 1220, 1292`):**
   - Implement global lock order (`pg_advisory_xact_lock(hashtextextended('rms:offline_sync:' || $1::uuid::text, 0))` → `restaurant_tables → orders → order_requests → bills → payments → reservations → ingredients → staff → daily_sequences`), `withTransaction` retrying ONLY `40001`/`40P01`, `SAVEPOINT` offline idempotency, and wrap `PATCH /api/kitchen/orders/:id/priority` (`kitchen.routes.ts:593–669`) in `withTransaction` enforcing `expectedVersion`.
   - Convert `BILL_VOIDED` and `BILL_RECALCULATED` inserts in `order-request.service.ts` (`1036, 1058, 1220, 1292`) into two-step in-TX creation (`INSERT ... status='PENDING', settled_by_staff_id=NULL, settled_at=NULL` followed immediately by `UPDATE ... SET status='SETTLED', settled_by_staff_id=$staffId, settled_at=now() WHERE id=$id AND status='PENDING'`) to comply with the strict `financial_adjustments` `PENDING → SETTLED` RLS lifecycle.
   - Update `seedBootstrapData()` (`server/src/db/seed.ts`) so runtime startup under `rms_app` validates `rms.role_permissions` via `SELECT` only (because `INSERT`/`UPDATE`/`DELETE` on `role_permissions` are restricted to migration/bootstrap owner `postgres`).
3. **Reservation Override Defense-in-Depth & Actor Authentication in Services:**
   - Ensure `approveReservation` and `assignReservationTable` verify authenticated `staffRole` (`OWNER`/`ADMIN`) inside the service layer (matching `checkInReservation:1091`), and ensure Express always passes only the real authenticated actor `staffId` into `assigned_by_staff_id` alongside `trg_res_assign_override_guard` and `chk_res_assign_slot_range_valid` (`[)` finite non-empty bounds).
4. **`Asia/Kathmandu` Date Boundary Alignment:**
   - Update `reports.service.ts`, `settings.routes.ts:94` (`todayRevenue`, also joining `rms.bills` and excluding `VOID` bills), `admin-orders.routes.ts:194` (`completedTodayCount`), `order.service.ts:230`, `billing.service.ts:1319`, `feedback.service.ts:261,265`, and `reservation.service.ts:42` (`+05:45` slot parsing).
5. **Supabase Storage (`rms-public` / `rms-private`) & Workbox PWA Update:**
   - Migrate `server/src/security/upload.ts` and `/api/evidence/:filename` to upload to `rms-public` / stream-proxy from `rms-private`; update `client/vite.config.ts` Workbox runtimeCaching so public bucket images cache cleanly for offline menu browsing while `rms-private` / `/api/evidence/*` stays `NetworkOnly`.
6. **Local PostgreSQL 17 Docker Integration Suite & Runtime DDL Validation (Pending):**
   - Local `docker` / `psql` are not installed on the current workstation and live Supabase execution is prohibited during Stage 2, so runtime execution of `001_initial_pg_schema.sql` against PostgreSQL 17 remains **pending / not verified at runtime**. Once Docker PG 17 (or approved Supabase Dev) is available, execute `001_initial_pg_schema.sql` and run integration suites under `rms_app` (`TEST_DATABASE_URL`) validating RLS, column grants, triggers, locking, idempotency, and full regression parity.
