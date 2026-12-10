export const MIGRATION_005_ID = '005_audit_integrity';

export const MIGRATION_005_SQL = `
ALTER TABLE payments ADD COLUMN submitted_by_customer_session_id TEXT REFERENCES customer_sessions(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_payments_submitted_session ON payments(submitted_by_customer_session_id);
`;
