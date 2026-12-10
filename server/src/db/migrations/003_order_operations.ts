export const MIGRATION_003_ID = '003_order_operations';

export const MIGRATION_003_SQL = `
ALTER TABLE orders ADD COLUMN served_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN rejected_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN rejected_at TEXT;
`;
