export const MIGRATION_008_ID = '008_phase8_offline_sync';

export const MIGRATION_008_SQL = `
ALTER TABLE restaurant_settings ADD COLUMN menu_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE offline_sync_records ADD COLUMN http_status INTEGER NOT NULL DEFAULT 200;
ALTER TABLE offline_sync_records ADD COLUMN response_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE offline_sync_records ADD COLUMN actor_key TEXT NOT NULL DEFAULT '';
ALTER TABLE offline_sync_records ADD COLUMN resolved_at TEXT;
ALTER TABLE offline_sync_records ADD COLUMN resolved_by_staff_id TEXT REFERENCES staff(id) ON DELETE SET NULL;
ALTER TABLE offline_sync_records ADD COLUMN resolution_choice TEXT;
ALTER TABLE offline_sync_records ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_offline_sync_entity ON offline_sync_records(entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_offline_sync_status ON offline_sync_records(status, created_at DESC);
`;
