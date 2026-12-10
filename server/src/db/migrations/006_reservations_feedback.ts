export const MIGRATION_006_ID = '006_reservations_feedback';

export const MIGRATION_006_SQL = `
ALTER TABLE restaurant_settings ADD COLUMN reservation_default_duration_minutes INTEGER NOT NULL DEFAULT 90;
ALTER TABLE restaurant_settings ADD COLUMN reservation_slot_buffer_minutes INTEGER NOT NULL DEFAULT 0;

ALTER TABLE reservations ADD COLUMN client_mutation_id TEXT;
ALTER TABLE reservations ADD COLUMN public_access_token_hash TEXT;
ALTER TABLE reservations ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 90;
ALTER TABLE reservations ADD COLUMN checked_in_at TEXT;
ALTER TABLE reservations ADD COLUMN checked_in_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE reservations ADD COLUMN cancellation_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE reservations ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_client_mutation_id ON reservations(client_mutation_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservations_public_token_hash ON reservations(public_access_token_hash);
CREATE INDEX IF NOT EXISTS idx_reservations_table_date_status ON reservations(table_id, reservation_date, status);

CREATE TABLE IF NOT EXISTS reservation_status_history (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status TEXT NOT NULL CHECK (to_status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'CHECKED_IN', 'DETAILS_UPDATED', 'TABLE_ASSIGNED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('CUSTOMER', 'STAFF', 'SYSTEM')),
  actor_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  actor_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reservation_history_res_id ON reservation_status_history(reservation_id, created_at);

CREATE TABLE IF NOT EXISTS reservation_table_assignments (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  table_id TEXT NOT NULL REFERENCES restaurant_tables(id) ON DELETE RESTRICT,
  assigned_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL,
  is_override INTEGER NOT NULL DEFAULT 0 CHECK (is_override IN (0, 1)),
  override_reason TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  assigned_at TEXT NOT NULL,
  released_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_reservation_table_assign_res ON reservation_table_assignments(reservation_id, is_active);
CREATE INDEX IF NOT EXISTS idx_reservation_table_assign_tbl ON reservation_table_assignments(table_id, is_active);

ALTER TABLE customer_reviews ADD COLUMN status TEXT NOT NULL DEFAULT 'PUBLISHED' CHECK (status IN ('PUBLISHED', 'HIDDEN'));
ALTER TABLE customer_reviews ADD COLUMN updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_customer_reviews_created_at ON customer_reviews(created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_item_ratings_unique_item ON menu_item_ratings(review_id, menu_item_id);
`;
