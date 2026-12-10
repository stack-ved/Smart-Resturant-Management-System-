import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { StaffRole } from '@rms/shared';

export interface AuditEntryInput {
  actorStaffId?: string | null;
  actorRole?: StaffRole | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  details?: Record<string, unknown>;
  ipAddress?: string | null;
}

export function recordAuditLog(db: DatabaseSync, entry: AuditEntryInput): string {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO audit_logs (
      id, actor_staff_id, actor_role, action, entity_type, entity_id, details_json, ip_address, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    entry.actorStaffId ?? null,
    entry.actorRole ?? null,
    entry.action,
    entry.entityType,
    entry.entityId ?? null,
    JSON.stringify(entry.details ?? {}),
    entry.ipAddress ?? null,
    now
  );
  return id;
}
