-- ============================================================================
-- RMS — Supabase PostgreSQL 17 Initial Schema Migration (Stage 2 Corrected)
-- Target Project: jaaekqbtaogejedyzyje
-- Target Schema: rms (private, excluded from Supabase Data API)
-- Reconciled Table Count: 40 total (39 application tables + 1 schema_migrations)
-- Global Lock Order:
--   restaurant_tables -> orders -> order_requests -> bills -> payments
--   -> reservations -> ingredients -> staff -> daily_sequences
-- IMPORTANT: Do NOT commit credentials/passwords in this file.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extensions & Private Schema Setup
-- ----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

CREATE SCHEMA IF NOT EXISTS rms;

-- Lock down rms schema from public/PostgREST roles
REVOKE ALL ON SCHEMA rms FROM PUBLIC;
REVOKE ALL ON SCHEMA rms FROM anon, authenticated, service_role;

-- Prevent future objects created by postgres in rms from leaking default grants
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA rms
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA rms
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA rms
  REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Dedicated Least-Privilege Backend Role (NOBYPASSRLS)
-- Supabase's postgres role is NOSUPERUSER (PG 17 CREATEROLE only).
-- In PostgreSQL 17 AlterRole(), passing NOSUPERUSER or NOBYPASSRLS unconditionally
-- requires SUPERUSER even when those attributes are already false.
-- Therefore: create with full least-privilege flags if absent, assert prohibited
-- elevated flags are false, alter only LOGIN and NOINHERIT if needed, and
-- explicitly assert all 6 role flags and zero role memberships from pg_roles.
-- Operator MUST configure a strong random password out-of-band before runtime:
--   ALTER ROLE rms_app WITH PASSWORD '<strong-secret>';
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_role pg_roles%ROWTYPE;
  v_bad_memberships INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
    CREATE ROLE rms_app
      LOGIN
      NOINHERIT
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOBYPASSRLS;
  END IF;

  SELECT * INTO v_role
  FROM pg_roles
  WHERE rolname = 'rms_app';

  IF v_role.rolsuper OR v_role.rolcreatedb OR v_role.rolcreaterole OR v_role.rolbypassrls THEN
    RAISE EXCEPTION
      'Role rms_app has prohibited elevated attribute(s): super=%, createdb=%, createrole=%, bypassrls=%',
      v_role.rolsuper, v_role.rolcreatedb, v_role.rolcreaterole, v_role.rolbypassrls
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF (NOT v_role.rolcanlogin) OR v_role.rolinherit THEN
    -- Only alter attributes permitted to non-superuser postgres (requires ADMIN OPTION on rms_app)
    ALTER ROLE rms_app WITH
      LOGIN
      NOINHERIT;
  END IF;

  SELECT * INTO v_role
  FROM pg_roles
  WHERE rolname = 'rms_app';

  IF NOT (
    v_role.rolcanlogin = true
    AND v_role.rolinherit = false
    AND v_role.rolsuper = false
    AND v_role.rolcreatedb = false
    AND v_role.rolcreaterole = false
    AND v_role.rolbypassrls = false
  ) THEN
    RAISE EXCEPTION
      'Role rms_app failed least-privilege verification: login=%, inherit=%, super=%, createdb=%, createrole=%, bypassrls=%',
      v_role.rolcanlogin, v_role.rolinherit, v_role.rolsuper,
      v_role.rolcreatedb, v_role.rolcreaterole, v_role.rolbypassrls
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*) INTO v_bad_memberships
  FROM pg_auth_members m
  WHERE m.member = v_role.oid;

  IF v_bad_memberships > 0 THEN
    RAISE EXCEPTION
      'Role rms_app must not hold memberships in other roles (found % membership row(s))',
      v_bad_memberships
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA rms TO rms_app;
GRANT USAGE ON SCHEMA extensions TO rms_app;

-- ----------------------------------------------------------------------------
-- 3. Migration Metadata Table (Non-Application Table)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rms.schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- 4. Application Tables (39 Tables)
-- ----------------------------------------------------------------------------

-- 4.1 RBAC & Staff
CREATE TABLE IF NOT EXISTS rms.roles (
  name TEXT PRIMARY KEY CHECK (name IN ('OWNER', 'ADMIN', 'CHEF', 'WAITER')),
  description TEXT NOT NULL
);

CREATE OR REPLACE FUNCTION rms.protect_system_roles()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rms
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.name IN ('OWNER', 'ADMIN', 'CHEF', 'WAITER') THEN
      RAISE EXCEPTION 'System role % cannot be deleted', OLD.name
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.name IS DISTINCT FROM OLD.name THEN
      RAISE EXCEPTION 'System role % cannot be renamed to %', OLD.name, NEW.name
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION rms.protect_system_roles() FROM PUBLIC, anon, authenticated, service_role, rms_app;

DROP TRIGGER IF EXISTS trg_roles_protect_system ON rms.roles;
CREATE TRIGGER trg_roles_protect_system
  BEFORE UPDATE OR DELETE ON rms.roles
  FOR EACH ROW
  EXECUTE FUNCTION rms.protect_system_roles();

CREATE TABLE IF NOT EXISTS rms.role_permissions (
  role_name TEXT NOT NULL REFERENCES rms.roles(name) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_name, permission)
);

CREATE OR REPLACE FUNCTION rms.protect_system_role_permissions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rms
AS $$
BEGIN
  IF OLD.role_name IN ('OWNER', 'ADMIN', 'CHEF', 'WAITER') THEN
    RAISE EXCEPTION 'System role permissions for % cannot be modified or deleted via %', OLD.role_name, TG_OP
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION rms.protect_system_role_permissions() FROM PUBLIC, anon, authenticated, service_role, rms_app;

DROP TRIGGER IF EXISTS trg_role_permissions_protect_system ON rms.role_permissions;
CREATE TRIGGER trg_role_permissions_protect_system
  BEFORE UPDATE OR DELETE ON rms.role_permissions
  FOR EACH ROW
  EXECUTE FUNCTION rms.protect_system_role_permissions();

CREATE TABLE IF NOT EXISTS rms.staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL REFERENCES rms.roles(name),
  pin_hash TEXT NOT NULL,
  is_primary_owner BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  preferred_language TEXT NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'ne')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_single_primary_owner
  ON rms.staff (is_primary_owner)
  WHERE is_primary_owner = true;

CREATE TABLE IF NOT EXISTS rms.staff_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash TEXT NOT NULL UNIQUE,
  staff_id UUID NOT NULL REFERENCES rms.staff(id) ON DELETE CASCADE,
  active_chef_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_staff_sessions_staff_id ON rms.staff_sessions (staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_sessions_expires_at ON rms.staff_sessions (expires_at);

-- 4.2 Restaurant Settings & Tables
CREATE TABLE IF NOT EXISTS rms.restaurant_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  restaurant_name TEXT NOT NULL,
  logo_url TEXT,
  phone TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  vat_percent NUMERIC(5, 2) NOT NULL DEFAULT 13 CHECK (vat_percent >= 0 AND vat_percent <= 100),
  service_charge_enabled BOOLEAN NOT NULL DEFAULT false,
  service_charge_percent NUMERIC(5, 2) NOT NULL DEFAULT 10 CHECK (service_charge_percent >= 0 AND service_charge_percent <= 100),
  default_language TEXT NOT NULL DEFAULT 'en' CHECK (default_language IN ('en', 'ne')),
  receipt_header TEXT NOT NULL DEFAULT '',
  receipt_footer TEXT NOT NULL DEFAULT 'Thank you for dining with us!',
  reservation_default_duration_minutes INTEGER NOT NULL DEFAULT 90 CHECK (reservation_default_duration_minutes > 0),
  reservation_slot_buffer_minutes INTEGER NOT NULL DEFAULT 0 CHECK (reservation_slot_buffer_minutes >= 0),
  menu_version INTEGER NOT NULL DEFAULT 1 CHECK (menu_version >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.restaurant_tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_number TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity > 0),
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'OCCUPIED', 'RESERVED', 'MERGED')),
  merged_into_table_id UUID REFERENCES rms.restaurant_tables(id) ON DELETE SET NULL,
  assigned_waiter_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.table_qr_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id UUID NOT NULL UNIQUE REFERENCES rms.restaurant_tables(id) ON DELETE CASCADE,
  qr_token TEXT NOT NULL UNIQUE,
  qr_token_hash TEXT NOT NULL UNIQUE,
  qr_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  rotated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.table_merges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_table_id UUID NOT NULL REFERENCES rms.restaurant_tables(id) ON DELETE CASCADE,
  child_table_id UUID NOT NULL REFERENCES rms.restaurant_tables(id) ON DELETE CASCADE,
  merged_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  merged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unmerged_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_table_merges_active
  ON rms.table_merges (parent_table_id, child_table_id)
  WHERE unmerged_at IS NULL;

-- 4.3 Menu Management
CREATE TABLE IF NOT EXISTS rms.food_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  description_ne TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES rms.food_categories(id) ON DELETE RESTRICT,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  description_ne TEXT NOT NULL DEFAULT '',
  base_price NUMERIC(12, 2) NOT NULL CHECK (base_price >= 0),
  image_url TEXT,
  prep_time_minutes INTEGER NOT NULL DEFAULT 15 CHECK (prep_time_minutes >= 0),
  spice_enabled BOOLEAN NOT NULL DEFAULT true,
  allowed_spice_levels JSONB NOT NULL DEFAULT '["MILD","MEDIUM","HOT"]'::jsonb,
  is_available BOOLEAN NOT NULL DEFAULT true,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_menu_items_category ON rms.menu_items (category_id);

CREATE TABLE IF NOT EXISTS rms.menu_item_sizes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item_id UUID NOT NULL REFERENCES rms.menu_items(id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  price_delta NUMERIC(12, 2) NOT NULL DEFAULT 0,
  is_default BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS rms.menu_item_addons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item_id UUID NOT NULL REFERENCES rms.menu_items(id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  group_name_en TEXT NOT NULL DEFAULT 'Add-ons',
  group_name_ne TEXT NOT NULL DEFAULT 'थप सामग्री',
  price NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  is_available BOOLEAN NOT NULL DEFAULT true
);

-- 4.4 Customer Sessions, Orders & Kitchen Operations
CREATE TABLE IF NOT EXISTS rms.customer_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id UUID NOT NULL REFERENCES rms.restaurant_tables(id) ON DELETE RESTRICT,
  session_token_hash TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ne')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_customer_sessions_table ON rms.customer_sessions (table_id);

CREATE TABLE IF NOT EXISTS rms.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL UNIQUE,
  client_mutation_id UUID UNIQUE,
  table_id UUID NOT NULL REFERENCES rms.restaurant_tables(id) ON DELETE RESTRICT,
  customer_session_id UUID REFERENCES rms.customer_sessions(id) ON DELETE SET NULL,
  placed_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED', 'COMPLETED', 'REJECTED', 'CANCELLED')),
  priority_rank INTEGER NOT NULL DEFAULT 0,
  assigned_chef_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  served_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  rejected_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  subtotal NUMERIC(12, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  service_charge_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  preparing_at TIMESTAMPTZ,
  ready_at TIMESTAMPTZ,
  served_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_orders_table_status ON rms.orders (table_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON rms.orders (created_at);

CREATE TABLE IF NOT EXISTS rms.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES rms.orders(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL REFERENCES rms.menu_items(id) ON DELETE RESTRICT,
  item_name_snapshot_en TEXT NOT NULL,
  item_name_snapshot_ne TEXT NOT NULL DEFAULT '',
  size_name_snapshot TEXT,
  spice_level TEXT CHECK (spice_level IN ('MILD', 'MEDIUM', 'HOT', 'EXTRA_HOT')),
  addons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  special_instructions TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
  addons_total NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (addons_total >= 0),
  line_total NUMERIC(12, 2) NOT NULL CHECK (line_total >= 0)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON rms.order_items (order_id);

CREATE TABLE IF NOT EXISTS rms.chef_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES rms.orders(id) ON DELETE RESTRICT,
  chef_staff_id UUID NOT NULL REFERENCES rms.staff(id) ON DELETE RESTRICT,
  assigned_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  unassigned_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS rms.order_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number TEXT,
  client_mutation_id UUID,
  order_id UUID NOT NULL REFERENCES rms.orders(id) ON DELETE RESTRICT,
  request_type TEXT NOT NULL CHECK (request_type IN ('CANCEL', 'MODIFY')),
  requested_by_customer_session_id UUID REFERENCES rms.customer_sessions(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  previous_snapshot_json JSONB NOT NULL,
  proposed_snapshot_json JSONB NOT NULL,
  resulting_snapshot_json JSONB,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  reviewed_by_role TEXT,
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  -- Mirrors 007_phase7_systems (no SQLite FK to avoid circular cycle with financial_adjustments.request_id)
  financial_adjustment_id UUID,
  order_version_at_request INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_requests_pending_unique
  ON rms.order_requests (order_id)
  WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_requests_mutation
  ON rms.order_requests (client_mutation_id)
  WHERE client_mutation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_requests_number
  ON rms.order_requests (request_number)
  WHERE request_number IS NOT NULL;

-- Immutable history: ON DELETE RESTRICT prevents cascading deletion from parent order/request
CREATE TABLE IF NOT EXISTS rms.order_request_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES rms.order_requests(id) ON DELETE RESTRICT,
  order_id UUID NOT NULL REFERENCES rms.orders(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('SUBMITTED', 'APPROVED', 'REJECTED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM')),
  actor_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_req_hist_req ON rms.order_request_history (request_id, created_at ASC);

-- Immutable activity log: ON DELETE RESTRICT prevents cascading deletion from parent order
CREATE TABLE IF NOT EXISTS rms.order_activity_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES rms.orders(id) ON DELETE RESTRICT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM')),
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_activity_order_id ON rms.order_activity_logs (order_id);

-- 4.5 Billing, Payments, Receipts & Financial Adjustments
CREATE TABLE IF NOT EXISTS rms.bills (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_number TEXT NOT NULL UNIQUE,
  client_mutation_id UUID UNIQUE,
  bill_type TEXT NOT NULL CHECK (bill_type IN ('INDIVIDUAL', 'COMBINED_TABLE')),
  table_id UUID NOT NULL REFERENCES rms.restaurant_tables(id) ON DELETE RESTRICT,
  customer_session_id UUID REFERENCES rms.customer_sessions(id) ON DELETE SET NULL,
  subtotal NUMERIC(12, 2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  vat_percent NUMERIC(5, 2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  service_charge_percent NUMERIC(5, 2) NOT NULL DEFAULT 0,
  service_charge_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'VOID')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bills_table_status ON rms.bills (table_id, status);
CREATE INDEX IF NOT EXISTS idx_bills_created_at ON rms.bills (created_at);

CREATE TABLE IF NOT EXISTS rms.bill_orders (
  bill_id UUID NOT NULL REFERENCES rms.bills(id) ON DELETE RESTRICT,
  order_id UUID NOT NULL REFERENCES rms.orders(id) ON DELETE RESTRICT,
  is_active_bill BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (bill_id, order_id)
);

CREATE INDEX IF NOT EXISTS idx_bill_orders_order_id ON rms.bill_orders (order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bill_orders_active_order
  ON rms.bill_orders (order_id)
  WHERE is_active_bill = true;

-- Trigger helper: derives bill_orders.is_active_bill strictly from bills.status <> 'VOID',
-- blocks un-voiding terminal VOID bills, and blocks direct manipulation of is_active_bill.
-- Owned by postgres (SECURITY DEFINER) so rms_app does not receive UPDATE on is_active_bill.
CREATE OR REPLACE FUNCTION rms.sync_bill_order_active_flag()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rms
AS $$
DECLARE
  v_bill_status TEXT;
BEGIN
  IF TG_TABLE_NAME = 'bill_orders' THEN
    SELECT b.status INTO v_bill_status
    FROM rms.bills b
    WHERE b.id = NEW.bill_id;

    IF v_bill_status IS NULL THEN
      RAISE EXCEPTION 'Referenced bill % does not exist', NEW.bill_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    NEW.is_active_bill := (v_bill_status <> 'VOID');
    RETURN NEW;

  ELSIF TG_TABLE_NAME = 'bills' THEN
    IF TG_OP = 'UPDATE' AND TG_WHEN = 'BEFORE' THEN
      IF OLD.status = 'VOID' AND NEW.status <> 'VOID' THEN
        RAISE EXCEPTION 'VOID bill % cannot transition back to %', OLD.id, NEW.status
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' AND TG_WHEN = 'AFTER' THEN
      IF NEW.status IS DISTINCT FROM OLD.status THEN
        UPDATE rms.bill_orders
        SET is_active_bill = (NEW.status <> 'VOID')
        WHERE bill_id = NEW.id;
      END IF;
      RETURN NULL;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION rms.sync_bill_order_active_flag() FROM PUBLIC, anon, authenticated, service_role, rms_app;

DROP TRIGGER IF EXISTS trg_bill_orders_sync_active ON rms.bill_orders;
CREATE TRIGGER trg_bill_orders_sync_active
  BEFORE INSERT OR UPDATE ON rms.bill_orders
  FOR EACH ROW
  EXECUTE FUNCTION rms.sync_bill_order_active_flag();

DROP TRIGGER IF EXISTS trg_bills_prevent_unvoid ON rms.bills;
CREATE TRIGGER trg_bills_prevent_unvoid
  BEFORE UPDATE OF status ON rms.bills
  FOR EACH ROW
  EXECUTE FUNCTION rms.sync_bill_order_active_flag();

DROP TRIGGER IF EXISTS trg_bills_sync_active_orders ON rms.bills;
CREATE TRIGGER trg_bills_sync_active_orders
  AFTER UPDATE OF status ON rms.bills
  FOR EACH ROW
  EXECUTE FUNCTION rms.sync_bill_order_active_flag();

CREATE TABLE IF NOT EXISTS rms.discounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id UUID NOT NULL REFERENCES rms.bills(id) ON DELETE RESTRICT,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENTAGE', 'FIXED')),
  value NUMERIC(12, 2) NOT NULL CHECK (value >= 0),
  amount_deducted NUMERIC(12, 2) NOT NULL CHECK (amount_deducted >= 0),
  reason TEXT NOT NULL,
  valid_until TIMESTAMPTZ,
  applied_by_staff_id UUID NOT NULL REFERENCES rms.staff(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.payment_configs (
  method TEXT PRIMARY KEY CHECK (method IN ('ESEWA', 'KHALTI', 'CASH', 'BANK_TRANSFER')),
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  display_name_en TEXT NOT NULL,
  display_name_ne TEXT NOT NULL,
  account_name TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  qr_image_url TEXT,
  instructions_en TEXT NOT NULL DEFAULT '',
  instructions_ne TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_number TEXT NOT NULL UNIQUE,
  client_mutation_id UUID UNIQUE,
  bill_id UUID NOT NULL REFERENCES rms.bills(id) ON DELETE RESTRICT,
  method TEXT NOT NULL CHECK (method IN ('ESEWA', 'KHALTI', 'CASH', 'BANK_TRANSFER')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUBMITTED_FOR_VERIFICATION', 'VERIFIED', 'REJECTED', 'FAILED')),
  transaction_reference TEXT NOT NULL DEFAULT '',
  evidence_image_url TEXT,
  submitted_by_customer_name TEXT NOT NULL DEFAULT '',
  submitted_by_customer_session_id UUID REFERENCES rms.customer_sessions(id) ON DELETE SET NULL,
  verified_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  verification_note TEXT NOT NULL DEFAULT '',
  verified_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payments_bill_status ON rms.payments (bill_id, status);
CREATE INDEX IF NOT EXISTS idx_payments_submitted_session ON rms.payments (submitted_by_customer_session_id);
CREATE INDEX IF NOT EXISTS idx_payments_verified_at ON rms.payments (verified_at) WHERE status = 'VERIFIED';
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_noncash_ref_active
  ON rms.payments (bill_id, method, lower(transaction_reference))
  WHERE method <> 'CASH'
    AND transaction_reference <> ''
    AND status IN ('SUBMITTED_FOR_VERIFICATION', 'VERIFIED');

-- Immutable payment verification ledger: ON DELETE RESTRICT prevents cascading deletion
CREATE TABLE IF NOT EXISTS rms.payment_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES rms.payments(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'CASH_CONFIRMED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF')),
  actor_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable receipt archive: ON DELETE RESTRICT on both bill_id and payment_id
CREATE TABLE IF NOT EXISTS rms.receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number TEXT NOT NULL UNIQUE,
  bill_id UUID NOT NULL REFERENCES rms.bills(id) ON DELETE RESTRICT,
  payment_id UUID REFERENCES rms.payments(id) ON DELETE RESTRICT,
  snapshot_json JSONB NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rms.financial_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  adjustment_number TEXT NOT NULL UNIQUE,
  bill_id UUID REFERENCES rms.bills(id) ON DELETE RESTRICT,
  order_id UUID REFERENCES rms.orders(id) ON DELETE RESTRICT,
  request_id UUID REFERENCES rms.order_requests(id) ON DELETE SET NULL,
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('REFUND_PENDING', 'ADDITIONAL_PAYMENT_DUE', 'BILL_VOIDED', 'BILL_RECALCULATED')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  previous_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  new_total NUMERIC(12, 2) NOT NULL DEFAULT 0,
  verified_paid_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SETTLED', 'CLOSED')),
  note TEXT NOT NULL DEFAULT '',
  created_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  settled_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ,
  CONSTRAINT chk_fin_adj_lifecycle_fields CHECK (
    (status = 'PENDING' AND settled_by_staff_id IS NULL AND settled_at IS NULL)
    OR
    (status IN ('SETTLED', 'CLOSED') AND settled_by_staff_id IS NOT NULL AND settled_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_fin_adj_bill ON rms.financial_adjustments (bill_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fin_adj_order ON rms.financial_adjustments (order_id, created_at DESC);

CREATE OR REPLACE FUNCTION rms.enforce_financial_adjustment_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rms
AS $$
BEGIN
  IF OLD.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Terminal financial_adjustment % in status % cannot be modified or reopened', OLD.id, OLD.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.adjustment_number IS DISTINCT FROM OLD.adjustment_number
     OR NEW.bill_id IS DISTINCT FROM OLD.bill_id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.adjustment_type IS DISTINCT FROM OLD.adjustment_type
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.previous_total IS DISTINCT FROM OLD.previous_total
     OR NEW.new_total IS DISTINCT FROM OLD.new_total
     OR NEW.verified_paid_amount IS DISTINCT FROM OLD.verified_paid_amount
     OR NEW.created_by_staff_id IS DISTINCT FROM OLD.created_by_staff_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Immutable identity, reference, or monetary fields on financial_adjustment % cannot be altered', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status NOT IN ('SETTLED', 'CLOSED')
     OR NEW.settled_by_staff_id IS NULL
     OR NEW.settled_at IS NULL THEN
    RAISE EXCEPTION 'financial_adjustment % can only transition from PENDING to SETTLED or CLOSED with settled_by_staff_id and settled_at', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION rms.enforce_financial_adjustment_lifecycle() FROM PUBLIC, anon, authenticated, service_role, rms_app;

DROP TRIGGER IF EXISTS trg_fin_adj_lifecycle ON rms.financial_adjustments;
CREATE TRIGGER trg_fin_adj_lifecycle
  BEFORE UPDATE ON rms.financial_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION rms.enforce_financial_adjustment_lifecycle();

-- 4.6 Reservations & Table Overlap Prevention
CREATE TABLE IF NOT EXISTS rms.reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_number TEXT NOT NULL UNIQUE,
  client_mutation_id UUID,
  public_access_token_hash TEXT,
  reservation_type TEXT NOT NULL CHECK (reservation_type IN ('ONLINE', 'WALK_IN')),
  table_id UUID REFERENCES rms.restaurant_tables(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  reservation_date DATE NOT NULL,
  reservation_time TIME NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 90 CHECK (duration_minutes > 0),
  guest_count INTEGER NOT NULL CHECK (guest_count > 0),
  occasion TEXT NOT NULL DEFAULT '',
  special_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED')),
  reviewed_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at TIMESTAMPTZ,
  checked_in_at TIMESTAMPTZ,
  checked_in_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  cancellation_reason TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reservations_date_status ON rms.reservations (reservation_date, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_client_mutation_id
  ON rms.reservations (client_mutation_id)
  WHERE client_mutation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_public_token_hash
  ON rms.reservations (public_access_token_hash)
  WHERE public_access_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_reservations_table_date_status
  ON rms.reservations (table_id, reservation_date, status);

-- Immutable reservation status history: ON DELETE RESTRICT prevents cascading deletion
CREATE TABLE IF NOT EXISTS rms.reservation_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES rms.reservations(id) ON DELETE RESTRICT,
  from_status TEXT,
  to_status TEXT NOT NULL CHECK (to_status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'CHECKED_IN', 'DETAILS_UPDATED', 'TABLE_ASSIGNED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM')),
  actor_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reservation_history_res_id
  ON rms.reservation_status_history (reservation_id, created_at);

CREATE TABLE IF NOT EXISTS rms.reservation_table_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL REFERENCES rms.reservations(id) ON DELETE RESTRICT,
  table_id UUID NOT NULL REFERENCES rms.restaurant_tables(id) ON DELETE RESTRICT,
  assigned_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE RESTRICT,
  slot_range TSTZRANGE NOT NULL,
  is_override BOOLEAN NOT NULL DEFAULT false,
  override_reason TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT true,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at TIMESTAMPTZ,
  CONSTRAINT chk_res_assign_slot_range_valid CHECK (
    NOT isempty(slot_range)
    AND lower_inc(slot_range) = true
    AND upper_inc(slot_range) = false
    AND lower(slot_range) IS NOT NULL
    AND upper(slot_range) IS NOT NULL
    AND NOT lower_inf(slot_range)
    AND NOT upper_inf(slot_range)
    AND lower(slot_range) < upper(slot_range)
  ),
  CONSTRAINT chk_res_assign_override_reason CHECK (
    (is_override = false AND override_reason = '')
    OR
    (is_override = true AND length(btrim(override_reason)) >= 3 AND assigned_by_staff_id IS NOT NULL)
  ),
  CONSTRAINT ex_res_table_no_overlap
    EXCLUDE USING gist (table_id WITH =, slot_range WITH &&)
    WHERE (is_active = true AND is_override = false)
);

CREATE INDEX IF NOT EXISTS idx_reservation_table_assign_res
  ON rms.reservation_table_assignments (reservation_id, is_active);
CREATE INDEX IF NOT EXISTS idx_reservation_table_assign_tbl
  ON rms.reservation_table_assignments (table_id, is_active);

-- Enforce that only an active OWNER or ADMIN can create/retain is_override = true
CREATE OR REPLACE FUNCTION rms.enforce_reservation_override_authority()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rms
AS $$
DECLARE
  v_role TEXT;
BEGIN
  IF NEW.is_override = true THEN
    IF NEW.assigned_by_staff_id IS NULL OR length(btrim(NEW.override_reason)) < 3 THEN
      RAISE EXCEPTION 'Reservation conflict override requires staff actor and non-empty reason (min 3 chars)'
        USING ERRCODE = 'check_violation';
    END IF;

    SELECT s.role INTO v_role
    FROM rms.staff s
    WHERE s.id = NEW.assigned_by_staff_id
      AND s.is_active = true;

    IF v_role IS NULL OR v_role NOT IN ('OWNER', 'ADMIN') THEN
      RAISE EXCEPTION 'Only an active OWNER or ADMIN can authorize a reservation conflict override'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION rms.enforce_reservation_override_authority() FROM PUBLIC, anon, authenticated, service_role, rms_app;

DROP TRIGGER IF EXISTS trg_res_assign_override_guard ON rms.reservation_table_assignments;
CREATE TRIGGER trg_res_assign_override_guard
  BEFORE INSERT OR UPDATE ON rms.reservation_table_assignments
  FOR EACH ROW
  EXECUTE FUNCTION rms.enforce_reservation_override_authority();

-- 4.7 Inventory & Low-Stock Alerts
CREATE TABLE IF NOT EXISTS rms.ingredients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL,
  current_quantity NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (current_quantity >= 0),
  min_threshold NUMERIC(14, 3) NOT NULL DEFAULT 0 CHECK (min_threshold >= 0),
  notes TEXT NOT NULL DEFAULT '',
  updated_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Immutable inventory movement ledger: ON DELETE RESTRICT prevents cascading deletion
CREATE TABLE IF NOT EXISTS rms.inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id UUID NOT NULL REFERENCES rms.ingredients(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL DEFAULT 'CORRECTION' CHECK (movement_type IN ('ADDITION', 'REDUCTION', 'CORRECTION')),
  client_mutation_id UUID,
  delta_quantity NUMERIC(14, 3) NOT NULL,
  previous_quantity NUMERIC(14, 3) NOT NULL,
  new_quantity NUMERIC(14, 3) NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  actor_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_inventory_movements_ing
  ON rms.inventory_movements (ingredient_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inv_move_mutation
  ON rms.inventory_movements (client_mutation_id)
  WHERE client_mutation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS rms.low_stock_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ingredient_id UUID NOT NULL REFERENCES rms.ingredients(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RESOLVED')),
  triggered_quantity NUMERIC(14, 3) NOT NULL,
  threshold_quantity NUMERIC(14, 3) NOT NULL,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_low_stock_active_unique
  ON rms.low_stock_alerts (ingredient_id)
  WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_low_stock_status
  ON rms.low_stock_alerts (status, triggered_at DESC);

-- 4.8 Feedback & Ratings
CREATE TABLE IF NOT EXISTS rms.customer_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES rms.orders(id) ON DELETE RESTRICT,
  customer_session_id UUID REFERENCES rms.customer_sessions(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  taste_rating INTEGER NOT NULL CHECK (taste_rating BETWEEN 1 AND 5),
  quality_rating INTEGER NOT NULL CHECK (quality_rating BETWEEN 1 AND 5),
  presentation_rating INTEGER NOT NULL CHECK (presentation_rating BETWEEN 1 AND 5),
  service_rating INTEGER NOT NULL CHECK (service_rating BETWEEN 1 AND 5),
  ambience_rating INTEGER NOT NULL CHECK (ambience_rating BETWEEN 1 AND 5),
  overall_rating INTEGER NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('PUBLISHED', 'HIDDEN')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_customer_reviews_created_at ON rms.customer_reviews (created_at);

CREATE TABLE IF NOT EXISTS rms.menu_item_ratings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES rms.customer_reviews(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL REFERENCES rms.menu_items(id) ON DELETE RESTRICT,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT ''
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_item_ratings_unique_item
  ON rms.menu_item_ratings (review_id, menu_item_id);

-- 4.9 Notifications, Audit Logs, Offline Sync & Atomic Sequences
CREATE TABLE IF NOT EXISTS rms.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  target_role TEXT CHECK (target_role IN ('OWNER', 'ADMIN', 'CHEF', 'WAITER')),
  target_staff_id UUID REFERENCES rms.staff(id) ON DELETE CASCADE,
  target_customer_session_id UUID REFERENCES rms.customer_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  dedup_key TEXT,
  title_en TEXT NOT NULL,
  title_ne TEXT NOT NULL DEFAULT '',
  message_en TEXT NOT NULL,
  message_ne TEXT NOT NULL DEFAULT '',
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup
  ON rms.notifications (dedup_key)
  WHERE dedup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_role
  ON rms.notifications (target_role, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_customer
  ON rms.notifications (target_customer_session_id, is_read, created_at DESC);

-- Immutable security audit log
CREATE TABLE IF NOT EXISTS rms.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON rms.audit_logs (created_at);

-- Idempotency & conflict ledger (serialized via pg_advisory_xact_lock + SAVEPOINT; no PROCESSING state needed)
CREATE TABLE IF NOT EXISTS rms.offline_sync_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_device_id TEXT NOT NULL,
  client_mutation_id UUID NOT NULL UNIQUE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('APPLIED', 'CONFLICT', 'REJECTED')),
  conflict_reason TEXT,
  server_version INTEGER,
  http_status INTEGER NOT NULL DEFAULT 200,
  response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_key TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ,
  resolved_by_staff_id UUID REFERENCES rms.staff(id) ON DELETE SET NULL,
  resolution_choice TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_offline_sync_entity
  ON rms.offline_sync_records (entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_offline_sync_status
  ON rms.offline_sync_records (status, created_at DESC);

CREATE TABLE IF NOT EXISTS rms.daily_sequences (
  prefix TEXT NOT NULL CHECK (prefix IN ('ORD', 'BILL', 'PAY', 'RCP', 'RSV', 'REQ', 'ADJ')),
  biz_date DATE NOT NULL,
  last_val INTEGER NOT NULL CHECK (last_val >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (prefix, biz_date)
);

CREATE OR REPLACE FUNCTION rms.prevent_daily_sequence_regression()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rms
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.last_val <> 1 THEN
      RAISE EXCEPTION 'daily_sequences initial insert must start with last_val = 1 (prefix=%, biz_date=%, got=%)',
        NEW.prefix, NEW.biz_date, NEW.last_val
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.prefix IS DISTINCT FROM OLD.prefix OR NEW.biz_date IS DISTINCT FROM OLD.biz_date THEN
      RAISE EXCEPTION 'daily_sequences identity (prefix=%, biz_date=%) is immutable', OLD.prefix, OLD.biz_date
        USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.last_val < OLD.last_val THEN
      RAISE EXCEPTION 'daily_sequences.last_val cannot decrease (prefix=%, biz_date=%, old=%, new=%)',
        OLD.prefix, OLD.biz_date, OLD.last_val, NEW.last_val
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION rms.prevent_daily_sequence_regression() FROM PUBLIC, anon, authenticated, service_role, rms_app;

DROP TRIGGER IF EXISTS trg_daily_sequences_monotonic ON rms.daily_sequences;
CREATE TRIGGER trg_daily_sequences_monotonic
  BEFORE INSERT OR UPDATE ON rms.daily_sequences
  FOR EACH ROW
  EXECUTE FUNCTION rms.prevent_daily_sequence_regression();

-- ----------------------------------------------------------------------------
-- 5. Explicit Row-Level Security (All 40 Tables) + Zero Public/Anon/Auth Access
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'schema_migrations',
    'roles', 'role_permissions', 'staff', 'staff_sessions',
    'restaurant_settings', 'restaurant_tables', 'table_qr_tokens', 'table_merges',
    'food_categories', 'menu_items', 'menu_item_sizes', 'menu_item_addons',
    'customer_sessions', 'orders', 'order_items', 'chef_assignments',
    'order_requests', 'order_request_history', 'order_activity_logs',
    'bills', 'bill_orders', 'discounts', 'payment_configs',
    'payments', 'payment_verifications', 'receipts', 'financial_adjustments',
    'reservations', 'reservation_status_history', 'reservation_table_assignments',
    'ingredients', 'inventory_movements', 'low_stock_alerts',
    'customer_reviews', 'menu_item_ratings',
    'notifications', 'audit_logs', 'offline_sync_records', 'daily_sequences'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE rms.%I FROM PUBLIC, anon, authenticated, service_role;', tbl);
    EXECUTE format('ALTER TABLE rms.%I ENABLE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END
$$;

-- ----------------------------------------------------------------------------
-- 6. Least-Privilege Grants & RLS Policies for rms_app (NOBYPASSRLS)
-- ----------------------------------------------------------------------------

-- 6.1 Full CRUD Tables (8 tables where runtime workflows legitimately DELETE)
DO $$
DECLARE
  tbl TEXT;
  full_crud_tables TEXT[] := ARRAY[
    'staff_sessions', 'table_qr_tokens',
    'food_categories', 'menu_items', 'menu_item_sizes', 'menu_item_addons',
    'order_items', 'notifications'
  ];
BEGIN
  FOREACH tbl IN ARRAY full_crud_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE rms.%I FROM rms_app;', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE rms.%I TO rms_app;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rms_app_rw ON rms.%I;', tbl);
    EXECUTE format(
      'CREATE POLICY rms_app_rw ON rms.%I FOR ALL TO rms_app USING (true) WITH CHECK (true);',
      tbl
    );
  END LOOP;
END
$$;

-- 6.2 Core Operational Tables Without Hard DELETE (19 tables: SELECT, INSERT, UPDATE only)
DO $$
DECLARE
  tbl TEXT;
  no_delete_operational_tables TEXT[] := ARRAY[
    'staff', 'restaurant_settings', 'restaurant_tables', 'table_merges',
    'customer_sessions', 'orders', 'chef_assignments', 'order_requests',
    'bills', 'discounts', 'payment_configs', 'payments',
    'reservations', 'reservation_table_assignments',
    'ingredients', 'low_stock_alerts',
    'customer_reviews', 'menu_item_ratings', 'offline_sync_records'
  ];
BEGIN
  FOREACH tbl IN ARRAY no_delete_operational_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE rms.%I FROM rms_app;', tbl);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE rms.%I TO rms_app;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rms_app_select ON rms.%I;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rms_app_insert ON rms.%I;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rms_app_update ON rms.%I;', tbl);
    EXECUTE format('CREATE POLICY rms_app_select ON rms.%I FOR SELECT TO rms_app USING (true);', tbl);
    EXECUTE format('CREATE POLICY rms_app_insert ON rms.%I FOR INSERT TO rms_app WITH CHECK (true);', tbl);
    EXECUTE format('CREATE POLICY rms_app_update ON rms.%I FOR UPDATE TO rms_app USING (true) WITH CHECK (true);', tbl);
  END LOOP;
END
$$;

-- 6.2b Protected System RBAC Tables (2 tables: roles allows description UPDATE only; role_permissions is SELECT only for rms_app)
REVOKE ALL ON TABLE rms.roles FROM rms_app;
GRANT SELECT, INSERT ON TABLE rms.roles TO rms_app;
GRANT UPDATE (description) ON TABLE rms.roles TO rms_app;
DROP POLICY IF EXISTS rms_app_select ON rms.roles;
DROP POLICY IF EXISTS rms_app_insert ON rms.roles;
DROP POLICY IF EXISTS rms_app_update ON rms.roles;
CREATE POLICY rms_app_select ON rms.roles FOR SELECT TO rms_app USING (true);
CREATE POLICY rms_app_insert ON rms.roles FOR INSERT TO rms_app WITH CHECK (true);
CREATE POLICY rms_app_update ON rms.roles FOR UPDATE TO rms_app USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE rms.role_permissions FROM rms_app;
GRANT SELECT ON TABLE rms.role_permissions TO rms_app;
DROP POLICY IF EXISTS rms_app_rw ON rms.role_permissions;
DROP POLICY IF EXISTS rms_app_select ON rms.role_permissions;
DROP POLICY IF EXISTS rms_app_insert ON rms.role_permissions;
CREATE POLICY rms_app_select ON rms.role_permissions FOR SELECT TO rms_app USING (true);

-- 6.3 Trigger-Protected Bill-Order Link Table (1 table: SELECT + INSERT(bill_id, order_id) only; NO UPDATE/DELETE)
REVOKE ALL ON TABLE rms.bill_orders FROM rms_app;
GRANT SELECT ON TABLE rms.bill_orders TO rms_app;
GRANT INSERT (bill_id, order_id) ON TABLE rms.bill_orders TO rms_app;
DROP POLICY IF EXISTS rms_app_select ON rms.bill_orders;
DROP POLICY IF EXISTS rms_app_insert ON rms.bill_orders;
DROP POLICY IF EXISTS rms_app_delete ON rms.bill_orders;
CREATE POLICY rms_app_select ON rms.bill_orders FOR SELECT TO rms_app USING (true);
CREATE POLICY rms_app_insert ON rms.bill_orders FOR INSERT TO rms_app WITH CHECK (true);

-- 6.4 Column-Restricted Update Ledgers (2 tables: SELECT, INSERT + strict column UPDATE)
-- 6.4a financial_adjustments: INSERT limited to PENDING w/ unset settlement fields; UPDATE limited to settlement cols
REVOKE ALL ON TABLE rms.financial_adjustments FROM rms_app;
GRANT SELECT, INSERT ON TABLE rms.financial_adjustments TO rms_app;
GRANT UPDATE (status, settled_by_staff_id, settled_at, note) ON TABLE rms.financial_adjustments TO rms_app;
DROP POLICY IF EXISTS rms_app_select ON rms.financial_adjustments;
DROP POLICY IF EXISTS rms_app_insert ON rms.financial_adjustments;
DROP POLICY IF EXISTS rms_app_update ON rms.financial_adjustments;
CREATE POLICY rms_app_select ON rms.financial_adjustments FOR SELECT TO rms_app USING (true);
CREATE POLICY rms_app_insert ON rms.financial_adjustments
  FOR INSERT TO rms_app
  WITH CHECK (
    status = 'PENDING'
    AND settled_by_staff_id IS NULL
    AND settled_at IS NULL
  );
CREATE POLICY rms_app_update ON rms.financial_adjustments
  FOR UPDATE TO rms_app
  USING (status = 'PENDING')
  WITH CHECK (
    status IN ('SETTLED', 'CLOSED')
    AND settled_by_staff_id IS NOT NULL
    AND settled_at IS NOT NULL
  );

-- 6.4b daily_sequences: initial INSERT restricted to last_val = 1; UPDATE limited to counter maintenance cols
REVOKE ALL ON TABLE rms.daily_sequences FROM rms_app;
GRANT SELECT, INSERT ON TABLE rms.daily_sequences TO rms_app;
GRANT UPDATE (last_val, updated_at) ON TABLE rms.daily_sequences TO rms_app;
DROP POLICY IF EXISTS rms_app_select ON rms.daily_sequences;
DROP POLICY IF EXISTS rms_app_insert ON rms.daily_sequences;
DROP POLICY IF EXISTS rms_app_update ON rms.daily_sequences;
CREATE POLICY rms_app_select ON rms.daily_sequences FOR SELECT TO rms_app USING (true);
CREATE POLICY rms_app_insert ON rms.daily_sequences FOR INSERT TO rms_app WITH CHECK (last_val = 1);
CREATE POLICY rms_app_update ON rms.daily_sequences FOR UPDATE TO rms_app USING (true) WITH CHECK (true);

-- 6.5 Strictly Immutable Audit, History & Financial Record Tables (7 tables: SELECT + INSERT only)
DO $$
DECLARE
  tbl TEXT;
  immutable_tables TEXT[] := ARRAY[
    'audit_logs',
    'order_activity_logs',
    'payment_verifications',
    'receipts',
    'inventory_movements',
    'reservation_status_history',
    'order_request_history'
  ];
BEGIN
  FOREACH tbl IN ARRAY immutable_tables LOOP
    EXECUTE format('REVOKE ALL ON TABLE rms.%I FROM rms_app;', tbl);
    EXECUTE format('GRANT SELECT, INSERT ON TABLE rms.%I TO rms_app;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rms_app_select ON rms.%I;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS rms_app_insert ON rms.%I;', tbl);
    EXECUTE format('CREATE POLICY rms_app_select ON rms.%I FOR SELECT TO rms_app USING (true);', tbl);
    EXECUTE format('CREATE POLICY rms_app_insert ON rms.%I FOR INSERT TO rms_app WITH CHECK (true);', tbl);
  END LOOP;
END
$$;

-- 6.6 Migration Metadata Table (1 table: READ-ONLY for rms_app; postgres owns writes)
REVOKE ALL ON TABLE rms.schema_migrations FROM rms_app;
GRANT SELECT ON TABLE rms.schema_migrations TO rms_app;
DROP POLICY IF EXISTS rms_app_read_migrations ON rms.schema_migrations;
CREATE POLICY rms_app_read_migrations ON rms.schema_migrations FOR SELECT TO rms_app USING (true);

-- Record initial schema version in rms.schema_migrations
INSERT INTO rms.schema_migrations (id, applied_at)
VALUES ('001_initial_pg_schema', now())
ON CONFLICT (id) DO NOTHING;

COMMIT;
