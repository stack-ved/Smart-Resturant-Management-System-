export const MIGRATION_004_ID = '004_billing_enhancements';

export const MIGRATION_004_SQL = `
ALTER TABLE discounts ADD COLUMN valid_until TEXT;

CREATE INDEX IF NOT EXISTS idx_bill_orders_order_id ON bill_orders(order_id);
CREATE INDEX IF NOT EXISTS idx_bills_table_status ON bills(table_id, status);
`;
