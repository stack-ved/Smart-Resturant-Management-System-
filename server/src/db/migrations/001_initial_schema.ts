export const MIGRATION_001_ID = '001_initial_schema';

export const MIGRATION_001_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  name TEXT PRIMARY KEY CHECK (name IN ('OWNER', 'ADMIN', 'CHEF', 'WAITER')),
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_name TEXT NOT NULL REFERENCES roles(name) ON DELETE CASCADE,
  permission TEXT NOT NULL,
  PRIMARY KEY (role_name, permission)
);

CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL REFERENCES roles(name),
  pin_hash TEXT NOT NULL,
  is_primary_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_primary_owner IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  preferred_language TEXT NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'ne')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_single_primary_owner
  ON staff(is_primary_owner) WHERE is_primary_owner = 1;

CREATE TABLE IF NOT EXISTS staff_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  active_chef_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  ip_address TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_staff_sessions_staff_id ON staff_sessions(staff_id);
CREATE INDEX IF NOT EXISTS idx_staff_sessions_expires_at ON staff_sessions(expires_at);

CREATE TABLE IF NOT EXISTS restaurant_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  restaurant_name TEXT NOT NULL,
  logo_url TEXT,
  phone TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  vat_percent REAL NOT NULL DEFAULT 13 CHECK (vat_percent >= 0 AND vat_percent <= 100),
  service_charge_enabled INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_enabled IN (0, 1)),
  service_charge_percent REAL NOT NULL DEFAULT 10 CHECK (service_charge_percent >= 0 AND service_charge_percent <= 100),
  default_language TEXT NOT NULL DEFAULT 'en' CHECK (default_language IN ('en', 'ne')),
  receipt_header TEXT NOT NULL DEFAULT '',
  receipt_footer TEXT NOT NULL DEFAULT 'Thank you for dining with us!',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS restaurant_tables (
  id TEXT PRIMARY KEY,
  table_number TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  capacity INTEGER NOT NULL DEFAULT 4 CHECK (capacity > 0),
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'OCCUPIED', 'RESERVED', 'MERGED')),
  merged_into_table_id TEXT REFERENCES restaurant_tables(id) ON DELETE SET NULL,
  assigned_waiter_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS table_qr_tokens (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL UNIQUE REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  qr_token TEXT NOT NULL UNIQUE,
  qr_token_hash TEXT NOT NULL UNIQUE,
  qr_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  rotated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS table_merges (
  id TEXT PRIMARY KEY,
  parent_table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  child_table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE CASCADE,
  merged_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  merged_at TEXT NOT NULL,
  unmerged_at TEXT
);

CREATE TABLE IF NOT EXISTS food_categories (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  description_ne TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_items (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES food_categories(id) ON DELETE RESTRICT,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  description_ne TEXT NOT NULL DEFAULT '',
  base_price REAL NOT NULL CHECK (base_price >= 0),
  image_url TEXT,
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_menu_items_category ON menu_items(category_id);

CREATE TABLE IF NOT EXISTS menu_item_sizes (
  id TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  price_delta REAL NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1))
);

CREATE TABLE IF NOT EXISTS menu_item_addons (
  id TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
  is_available INTEGER NOT NULL DEFAULT 1 CHECK (is_available IN (0, 1))
);

CREATE TABLE IF NOT EXISTS customer_sessions (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  session_token_hash TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ne')),
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_customer_sessions_table ON customer_sessions(table_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_number TEXT NOT NULL UNIQUE,
  client_mutation_id TEXT UNIQUE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL,
  placed_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED', 'COMPLETED', 'REJECTED', 'CANCELLED')),
  priority_rank INTEGER NOT NULL DEFAULT 0,
  assigned_chef_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  rejection_reason TEXT,
  subtotal REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  vat_amount REAL NOT NULL DEFAULT 0,
  service_charge_amount REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  accepted_at TEXT,
  preparing_at TEXT,
  ready_at TEXT,
  served_at TEXT,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_orders_table_status ON orders(table_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE RESTRICT,
  item_name_snapshot_en TEXT NOT NULL,
  item_name_snapshot_ne TEXT NOT NULL DEFAULT '',
  size_name_snapshot TEXT,
  spice_level TEXT CHECK (spice_level IN ('MILD', 'MEDIUM', 'HOT', 'EXTRA_HOT')),
  addons_json TEXT NOT NULL DEFAULT '[]',
  special_instructions TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price REAL NOT NULL CHECK (unit_price >= 0),
  addons_total REAL NOT NULL DEFAULT 0 CHECK (addons_total >= 0),
  line_total REAL NOT NULL CHECK (line_total >= 0)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);

CREATE TABLE IF NOT EXISTS chef_assignments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  chef_staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  assigned_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  assigned_at TEXT NOT NULL,
  unassigned_at TEXT
);

CREATE TABLE IF NOT EXISTS order_requests (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  request_type TEXT NOT NULL CHECK (request_type IN ('CANCEL', 'MODIFY')),
  requested_by_customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL,
  reason TEXT NOT NULL,
  previous_snapshot_json TEXT NOT NULL,
  proposed_snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS order_activity_logs (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM')),
  actor_id TEXT,
  actor_name TEXT NOT NULL,
  action TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_activity_order_id ON order_activity_logs(order_id);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  bill_number TEXT NOT NULL UNIQUE,
  client_mutation_id TEXT UNIQUE,
  bill_type TEXT NOT NULL CHECK (bill_type IN ('INDIVIDUAL', 'COMBINED_TABLE')),
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL,
  subtotal REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  vat_percent REAL NOT NULL DEFAULT 0,
  vat_amount REAL NOT NULL DEFAULT 0,
  service_charge_percent REAL NOT NULL DEFAULT 0,
  service_charge_amount REAL NOT NULL DEFAULT 0,
  total_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIALLY_PAID', 'PAID', 'VOID')),
  version INTEGER NOT NULL DEFAULT 1,
  created_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bill_orders (
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  PRIMARY KEY (bill_id, order_id)
);

CREATE TABLE IF NOT EXISTS discounts (
  id TEXT PRIMARY KEY,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('PERCENTAGE', 'FIXED')),
  value REAL NOT NULL CHECK (value >= 0),
  amount_deducted REAL NOT NULL CHECK (amount_deducted >= 0),
  reason TEXT NOT NULL,
  applied_by_staff_id TEXT NOT NULL REFERENCES staff(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_configs (
  method TEXT PRIMARY KEY CHECK (method IN ('ESEWA', 'KHALTI', 'CASH', 'BANK_TRANSFER')),
  is_enabled INTEGER NOT NULL DEFAULT 1 CHECK (is_enabled IN (0, 1)),
  display_name_en TEXT NOT NULL,
  display_name_ne TEXT NOT NULL,
  account_name TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  qr_image_url TEXT,
  instructions_en TEXT NOT NULL DEFAULT '',
  instructions_ne TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  payment_number TEXT NOT NULL UNIQUE,
  client_mutation_id TEXT UNIQUE,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE RESTRICT,
  method TEXT NOT NULL CHECK (method IN ('ESEWA', 'KHALTI', 'CASH', 'BANK_TRANSFER')),
  amount REAL NOT NULL CHECK (amount >= 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SUBMITTED_FOR_VERIFICATION', 'VERIFIED', 'REJECTED', 'FAILED')),
  transaction_reference TEXT NOT NULL DEFAULT '',
  evidence_image_url TEXT,
  submitted_by_customer_name TEXT NOT NULL DEFAULT '',
  verified_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  verification_note TEXT NOT NULL DEFAULT '',
  verified_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_bill_status ON payments(bill_id, status);

CREATE TABLE IF NOT EXISTS payment_verifications (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'CASH_CONFIRMED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF')),
  actor_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  receipt_number TEXT NOT NULL UNIQUE,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE RESTRICT,
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  snapshot_json TEXT NOT NULL,
  issued_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reservations (
  id TEXT PRIMARY KEY,
  reservation_number TEXT NOT NULL UNIQUE,
  reservation_type TEXT NOT NULL CHECK (reservation_type IN ('ONLINE', 'WALK_IN')),
  table_id TEXT REFERENCES restaurant_tables(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  reservation_date TEXT NOT NULL,
  reservation_time TEXT NOT NULL,
  guest_count INTEGER NOT NULL CHECK (guest_count > 0),
  occasion TEXT NOT NULL DEFAULT '',
  special_notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED')),
  reviewed_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  review_note TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reservations_date_status ON reservations(reservation_date, status);

CREATE TABLE IF NOT EXISTS ingredients (
  id TEXT PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_ne TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL,
  current_quantity REAL NOT NULL DEFAULT 0 CHECK (current_quantity >= 0),
  min_threshold REAL NOT NULL DEFAULT 0 CHECK (min_threshold >= 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id TEXT PRIMARY KEY,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  delta_quantity REAL NOT NULL,
  previous_quantity REAL NOT NULL,
  new_quantity REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  actor_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customer_reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  taste_rating INTEGER NOT NULL CHECK (taste_rating BETWEEN 1 AND 5),
  quality_rating INTEGER NOT NULL CHECK (quality_rating BETWEEN 1 AND 5),
  presentation_rating INTEGER NOT NULL CHECK (presentation_rating BETWEEN 1 AND 5),
  service_rating INTEGER NOT NULL CHECK (service_rating BETWEEN 1 AND 5),
  ambience_rating INTEGER NOT NULL CHECK (ambience_rating BETWEEN 1 AND 5),
  overall_rating INTEGER NOT NULL CHECK (overall_rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_item_ratings (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES customer_reviews(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  target_role TEXT CHECK (target_role IN ('OWNER', 'ADMIN', 'CHEF', 'WAITER')),
  target_staff_id TEXT REFERENCES staff(id) ON DELETE CASCADE,
  target_customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title_en TEXT NOT NULL,
  title_ne TEXT NOT NULL DEFAULT '',
  message_en TEXT NOT NULL,
  message_ne TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL DEFAULT '{}',
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS offline_sync_records (
  id TEXT PRIMARY KEY,
  client_device_id TEXT NOT NULL,
  client_mutation_id TEXT NOT NULL UNIQUE,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('APPLIED', 'CONFLICT', 'REJECTED')),
  conflict_reason TEXT,
  server_version INTEGER,
  created_at TEXT NOT NULL
);
`;
