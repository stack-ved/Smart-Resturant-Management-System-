export const MIGRATION_007_ID = '007_phase7_systems';

export const MIGRATION_007_SQL = `
ALTER TABLE ingredients ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE ingredients ADD COLUMN updated_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL;

ALTER TABLE inventory_movements ADD COLUMN movement_type TEXT NOT NULL DEFAULT 'CORRECTION' CHECK (movement_type IN ('ADDITION', 'REDUCTION', 'CORRECTION'));
ALTER TABLE inventory_movements ADD COLUMN client_mutation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_inventory_movements_ing ON inventory_movements(ingredient_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_inv_move_mutation ON inventory_movements(client_mutation_id) WHERE client_mutation_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS low_stock_alerts (
  id TEXT PRIMARY KEY,
  ingredient_id TEXT NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'RESOLVED')),
  triggered_quantity REAL NOT NULL,
  threshold_quantity REAL NOT NULL,
  triggered_at TEXT NOT NULL,
  resolved_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_low_stock_active_unique ON low_stock_alerts(ingredient_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_low_stock_status ON low_stock_alerts(status, triggered_at DESC);

ALTER TABLE notifications ADD COLUMN entity_type TEXT;
ALTER TABLE notifications ADD COLUMN entity_id TEXT;
ALTER TABLE notifications ADD COLUMN dedup_key TEXT;
ALTER TABLE notifications ADD COLUMN read_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedup ON notifications(dedup_key) WHERE dedup_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_role ON notifications(target_role, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_customer ON notifications(target_customer_session_id, is_read, created_at DESC);

ALTER TABLE order_requests ADD COLUMN request_number TEXT;
ALTER TABLE order_requests ADD COLUMN client_mutation_id TEXT;
ALTER TABLE order_requests ADD COLUMN reviewed_by_role TEXT;
ALTER TABLE order_requests ADD COLUMN resulting_snapshot_json TEXT;
ALTER TABLE order_requests ADD COLUMN financial_adjustment_id TEXT;
ALTER TABLE order_requests ADD COLUMN order_version_at_request INTEGER NOT NULL DEFAULT 1;
ALTER TABLE order_requests ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE order_requests ADD COLUMN updated_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_requests_pending_unique ON order_requests(order_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_requests_mutation ON order_requests(client_mutation_id) WHERE client_mutation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_requests_number ON order_requests(request_number) WHERE request_number IS NOT NULL;

CREATE TABLE IF NOT EXISTS order_request_history (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES order_requests(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('SUBMITTED', 'APPROVED', 'REJECTED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM')),
  actor_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_req_hist_req ON order_request_history(request_id, created_at ASC);

CREATE TABLE IF NOT EXISTS financial_adjustments (
  id TEXT PRIMARY KEY,
  adjustment_number TEXT NOT NULL UNIQUE,
  bill_id TEXT REFERENCES bills(id) ON DELETE RESTRICT,
  order_id TEXT REFERENCES orders(id) ON DELETE RESTRICT,
  request_id TEXT REFERENCES order_requests(id) ON DELETE SET NULL,
  adjustment_type TEXT NOT NULL CHECK (adjustment_type IN ('REFUND_PENDING', 'ADDITIONAL_PAYMENT_DUE', 'BILL_VOIDED', 'BILL_RECALCULATED')),
  amount REAL NOT NULL CHECK (amount >= 0),
  previous_total REAL NOT NULL DEFAULT 0,
  new_total REAL NOT NULL DEFAULT 0,
  verified_paid_amount REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SETTLED', 'CLOSED')),
  note TEXT NOT NULL DEFAULT '',
  created_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  settled_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  settled_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_fin_adj_bill ON financial_adjustments(bill_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fin_adj_order ON financial_adjustments(order_id, created_at DESC);
`;
