# Smart Restaurant Management & Dine-In Ordering System — Architecture & Implementation Plan

## 1. System Overview & Scope
A single-restaurant, offline-first, real-time dine-in restaurant management platform connecting four synchronized interfaces through a unified relational database and WebSocket event bus:

1. **Customer Ordering Website (`/t/:qrToken`, `/reserve`)** — Mobile-first, no account registration, cryptographic QR table identification, multi-customer-per-table independent or combined billing, live order tracking, payment popup at `READY`, rating popup at `SERVED`.
2. **Chef / Kitchen Dashboard (`/kitchen`)** — Tablet/desktop Kanban board (`NEW`, `ACCEPTED`, `PREPARING`, `READY`, `COMPLETED`), shared kitchen terminal login + active chef identification/assignment, manual-only stage progression, sound & visual alerts.
3. **Waiter Dashboard (`/waiter`)** — Mobile-first waiter PIN login, table assignments & occupancy, proxy ordering, serving `READY` orders, checkout requests, zero access to financial reports, payment configs, or cash/online payment confirmation.
4. **Owner / Admin Dashboard (`/admin`)** — Fully responsive control center across desktop/tablet/mobile; Owner holds full ownership controls & protected primary owner account; Admin holds full operational controls without ownership controls or primary owner mutation.

---

## 2. Technology Stack

| Layer | Technology | Rationale |
|-------|------------|-----------|
| **Language** | TypeScript (strict) across `shared`, `server`, `client` | End-to-end type safety, shared validation & billing math |
| **Backend API** | Node.js 24 + Express + Socket.IO | Single-origin REST + persistent WebSocket real-time sync |
| **Database** | SQLite via built-in `node:sqlite` (`DatabaseSync`, WAL mode, FK enforced) | Zero external DB setup, ACID transactions, ideal for single-restaurant local/VPS hosting |
| **Auth & Security** | PIN auth hashed with `crypto.scryptSync` + per-user salt, HTTP-only HMAC/DB-backed session cookies, `helmet`, `express-rate-limit`, Zod input validation, RBAC middleware | Server-side enforcement on every endpoint & socket room |
| **Frontend** | React + Vite + React Router + Tailwind CSS + Lucide icons | Fast SPA, clean responsive layouts per interface |
| **Offline-First** | `vite-plugin-pwa` (Workbox Service Worker) + Dexie.js (IndexedDB) + Outbox Sync Queue | Durable local writes during outages + deterministic sync & conflict detection |
| **Receipts & QR** | `qrcode` (server signed tokens + SVG/PNG) + `jspdf` + print CSS | Printable & downloadable PDF itemized receipts & QR table cards |
| **i18n** | Typed English (`en`) & Nepali (`ne`) dictionary | Complete coverage across UI, statuses, notifications, receipts |
| **Testing** | Vitest + Supertest + React Testing Library + Playwright | Unit, API, RBAC security, DB, offline/sync, and browser E2E verification |

---

## 3. Unified Relational Database Model

All tables enforce foreign keys, UTC ISO timestamps, and UUID primary keys:
- **Access & Staff**: `roles`, `role_permissions`, `staff`, `staff_sessions`, `audit_logs`
- **Restaurant & Tables**: `restaurant_settings`, `tables`, `table_merges`
- **Menu**: `food_categories`, `menu_items`, `menu_item_sizes`, `menu_item_addons`
- **Customer & Orders**: `customer_sessions`, `orders`, `order_items`, `order_requests` (cancellations/modifications), `order_activity_logs`
- **Billing & Payments**: `bills`, `bill_orders`, `discounts`, `payment_configs` (eSewa, Khalti, Cash, Bank Transfer), `payments`, `payment_verifications`, `receipts`
- **Reservations & Feedback**: `reservations`, `customer_reviews`, `menu_item_ratings`
- **Inventory & Sync**: `ingredients`, `inventory_movements`, `notifications`, `offline_sync_records`

---

## 4. Security & RBAC Model

- **PIN Hashing**: Staff PINs (4–8 digits) are hashed using `crypto.scryptSync(pin, salt, 64)` with 16-byte random salt and verified with `crypto.timingSafeEqual`. Plain-text PINs are never persisted or logged.
- **Sessions**: Opaque 32-byte random token stored as SHA-256 hash in `staff_sessions` and delivered via `HttpOnly`, `SameSite=Lax` cookie (`rms_session`).
- **Kitchen Shared Terminal**: Kitchen terminal logs in with kitchen credentials or shared kitchen PIN, then identifies the active chef (`active_chef_id` stored on session & switchable via chef selector/PIN quick-switch) so all chefs see every order while modifications to assigned orders require matching `assigned_chef_id` (or Owner/Admin).
- **Table QR Security**: Each table has a high-entropy random `qr_token` (stored hashed + encrypted/admin-readable reference) rather than sequential `/t/1`. Customers cannot switch tables by editing a numeric URL parameter.
- **Primary Owner Protection**: `is_primary_owner = 1` cannot be deleted, disabled, demoted, or PIN-changed by an Admin.

---

## 5. Offline-First Synchronization & Conflict Resolution

- Every offline-mutable record uses client-generated UUIDs, an idempotent `client_mutation_id`, and an integer `version`.
- Local IndexedDB (`Dexie`) persists menu catalog, settings, tables, orders, bills, payments, and inventory locally, queuing mutations in `syncOutbox`.
- On reconnect, `POST /api/sync/batch` processes mutations transactionally in causal order:
  1. **Duplicate Prevention**: Existing `client_mutation_id` returns the prior server result idempotently.
  2. **Order Creation**: Always accepted offline with unique `client_mutation_id`; server assigns final sequential `order_number` while preserving client reference.
  3. **Order Status / Chef Assignment**: Optimistic lock on `expected_version`. If two chefs offline both claim or transition the same order, the first committed change wins; the second is flagged `CONFLICT` in `offline_sync_records` and surfaced in the UI without silently overwriting.
  4. **Payments & Cash Confirmation**: Offline submissions queue safely; duplicate payment submissions for the same bill/reference are rejected; manual verification/cash confirmation never auto-approves customer uploads.
  5. **Table Occupancy / Merges**: Server validates table merge/occupancy state; conflicting table actions surface a resolution alert to staff.

---

## 6. 9-Phase Implementation Plan

- **Phase 1**: Project foundation, monorepo, SQLite schema & migrations, PIN auth, RBAC, audit logging, multi-interface shell.
- **Phase 2**: Core Owner/Admin dashboard — settings, staff & PIN management, table CRUD, table merging, QR generation/download/print.
- **Phase 3**: Menu management (categories, items, photos, sizes, add-ons) & Customer QR ordering interface (multi-customer per table, search/filter, cart, order tracking).
- **Phase 4**: Chef Kanban dashboard (5 manual stages, assignments, priority, rejection, alerts) & Waiter mobile dashboard (proxy order, serve, tables, checkout request).
- **Phase 5**: Billing & Payment system — individual & combined bills, VAT, service charge, discounts, eSewa/Khalti/Cash/Bank Transfer configs, manual verification, receipts & PDF download.
- **Phase 6**: Online & walk-in reservations (manual approval, conflict prevention) & post-serve customer ratings/reviews.
- **Phase 7**: Manual ingredient inventory & low-stock alerts, financial reports (daily/weekly/monthly/yearly, no profit labels), live WebSocket & sound/browser notifications, cancellation/modification request approvals.
- **Phase 8**: Full offline-first PWA — Service Worker, Dexie IndexedDB, outbox queue, batch sync engine, conflict detection/resolution, disconnected testing.
- **Phase 9**: Luxury light-theme UI polish, Nepali/English completeness audit, responsive & accessibility audit, security hardening, full E2E suite.
