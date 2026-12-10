import type { DatabaseSync } from 'node:sqlite';
import { MIGRATION_001_ID, MIGRATION_001_SQL } from './migrations/001_initial_schema.js';
import { MIGRATION_002_ID, MIGRATION_002_SQL } from './migrations/002_menu_enhancements.js';
import { MIGRATION_003_ID, MIGRATION_003_SQL } from './migrations/003_order_operations.js';
import { MIGRATION_004_ID, MIGRATION_004_SQL } from './migrations/004_billing_enhancements.js';
import { MIGRATION_005_ID, MIGRATION_005_SQL } from './migrations/005_audit_integrity.js';
import { MIGRATION_006_ID, MIGRATION_006_SQL } from './migrations/006_reservations_feedback.js';
import { MIGRATION_007_ID, MIGRATION_007_SQL } from './migrations/007_phase7_systems.js';
import { MIGRATION_008_ID, MIGRATION_008_SQL } from './migrations/008_phase8_offline_sync.js';

interface Migration {
  id: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  { id: MIGRATION_001_ID, sql: MIGRATION_001_SQL },
  { id: MIGRATION_002_ID, sql: MIGRATION_002_SQL },
  { id: MIGRATION_003_ID, sql: MIGRATION_003_SQL },
  { id: MIGRATION_004_ID, sql: MIGRATION_004_SQL },
  { id: MIGRATION_005_ID, sql: MIGRATION_005_SQL },
  { id: MIGRATION_006_ID, sql: MIGRATION_006_SQL },
  { id: MIGRATION_007_ID, sql: MIGRATION_007_SQL },
  { id: MIGRATION_008_ID, sql: MIGRATION_008_SQL },
];

export function runMigrations(db: DatabaseSync): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedStmt = db.prepare('SELECT id FROM schema_migrations');
  const appliedRows = appliedStmt.all() as Array<{ id: string }>;
  const appliedSet = new Set(appliedRows.map((r) => r.id));

  const newlyApplied: string[] = [];

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.id)) {
      continue;
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
        migration.id,
        new Date().toISOString()
      );
      db.exec('COMMIT;');
      newlyApplied.push(migration.id);
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  return newlyApplied;
}
