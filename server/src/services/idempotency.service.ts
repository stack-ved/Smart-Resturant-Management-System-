import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { StaffRole, SyncConflictDetail } from '@rms/shared';
import { recordAuditLog } from './audit.service.js';

export interface StoredIdempotentResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

export function getCurrentMenuVersion(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT menu_version FROM restaurant_settings WHERE id = 'default' LIMIT 1")
    .get() as { menu_version?: number } | undefined;
  return Number(row?.menu_version ?? 1);
}

export function bumpMenuVersion(db: DatabaseSync): number {
  db.prepare("UPDATE restaurant_settings SET menu_version = menu_version + 1 WHERE id = 'default'").run();
  return getCurrentMenuVersion(db);
}

export function lookupIdempotentResponse(
  db: DatabaseSync,
  clientMutationId: string | undefined | null,
  actorKey: string
): { hit: boolean; conflict?: boolean; result?: StoredIdempotentResult } {
  if (!clientMutationId) return { hit: false };

  const row = db
    .prepare(`
      SELECT status, http_status, response_json, actor_key
      FROM offline_sync_records
      WHERE client_mutation_id = ?
      LIMIT 1
    `)
    .get(clientMutationId) as
    | {
        status: string;
        http_status: number;
        response_json: string;
        actor_key: string;
      }
    | undefined;

  if (!row || row.status !== 'APPLIED') {
    return { hit: false };
  }

  if (row.actor_key && row.actor_key !== actorKey) {
    return {
      hit: true,
      conflict: true,
      result: {
        httpStatus: 409,
        body: {
          error: 'Mutation ID belongs to another session or user',
          conflict: {
            conflictType: 'DUPLICATE_CONFLICT',
            message: 'Duplicate mutation ID used by a different session or user.',
            affectedEntityType: 'sync_mutation',
            affectedEntityId: clientMutationId,
            localAttempt: { clientMutationId },
            authoritativeState: null,
            resolutions: ['DISMISS'],
          } satisfies SyncConflictDetail,
        },
      },
    };
  }

  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(row.response_json || '{}');
  } catch {
    body = {};
  }

  return {
    hit: true,
    result: {
      httpStatus: Number(row.http_status || 200),
      body: { ...body, duplicate: true },
    },
  };
}

export function recordIdempotentMutation(
  db: DatabaseSync,
  input: {
    clientDeviceId?: string;
    clientMutationId: string;
    entityType: string;
    entityId: string;
    operation: string;
    payload: unknown;
    status: 'APPLIED' | 'CONFLICT' | 'REJECTED';
    httpStatus: number;
    responseBody: unknown;
    actorKey: string;
    conflictReason?: string | null;
    serverVersion?: number | null;
  }
): void {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO offline_sync_records (
      id, client_device_id, client_mutation_id, entity_type, entity_id,
      operation, payload_json, status, conflict_reason, server_version,
      http_status, response_json, actor_key, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(client_mutation_id) DO NOTHING
  `).run(
    crypto.randomUUID(),
    input.clientDeviceId ?? 'browser',
    input.clientMutationId,
    input.entityType,
    input.entityId,
    input.operation,
    JSON.stringify(input.payload ?? {}),
    input.status,
    input.conflictReason ?? null,
    input.serverVersion ?? null,
    input.httpStatus,
    JSON.stringify(input.responseBody ?? {}),
    input.actorKey,
    now,
    now
  );
}

export function resolveSyncConflictDecision(
  db: DatabaseSync,
  input: {
    clientMutationId: string;
    entityType: string;
    entityId: string;
    operation: string;
    conflictType: string;
    resolution: 'ACCEPT_SERVER' | 'REVIEW_AND_RESUBMIT' | 'DISMISS';
    note: string;
    actorStaffId: string | null;
    actorRole: StaffRole | null;
    customerSessionId: string | null;
    ipAddress: string | null;
  }
): void {
  const now = new Date().toISOString();

  const updated = db
    .prepare(`
      UPDATE offline_sync_records
      SET resolved_at = ?, resolved_by_staff_id = ?, resolution_choice = ?, updated_at = ?
      WHERE client_mutation_id = ?
    `)
    .run(now, input.actorStaffId, input.resolution, now, input.clientMutationId);

  if (updated.changes === 0) {
    db.prepare(`
      INSERT INTO offline_sync_records (
        id, client_device_id, client_mutation_id, entity_type, entity_id,
        operation, payload_json, status, conflict_reason, http_status,
        response_json, actor_key, resolved_at, resolved_by_staff_id,
        resolution_choice, created_at, updated_at
      ) VALUES (?, 'browser', ?, ?, ?, ?, '{}', 'CONFLICT', ?, 409, '{}', ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      input.clientMutationId,
      input.entityType,
      input.entityId,
      input.operation,
      input.conflictType,
      input.actorStaffId ? `staff:${input.actorStaffId}` : `customer:${input.customerSessionId ?? 'public'}`,
      now,
      input.actorStaffId,
      input.resolution,
      now,
      now
    );
  }

  recordAuditLog(db, {
    actorStaffId: input.actorStaffId,
    actorRole: input.actorRole,
    action: 'OFFLINE_SYNC_CONFLICT_RESOLVED',
    entityType: input.entityType,
    entityId: input.entityId,
    details: {
      clientMutationId: input.clientMutationId,
      operation: input.operation,
      conflictType: input.conflictType,
      resolution: input.resolution,
      note: input.note,
      customerSessionId: input.customerSessionId,
    },
    ipAddress: input.ipAddress,
  });
}
