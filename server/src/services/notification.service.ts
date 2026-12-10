import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import type { NotificationRecord, StaffRole } from '@rms/shared';

export class NotificationDomainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface CreateNotificationInput {
  targetRole?: StaffRole | null;
  targetStaffId?: string | null;
  targetCustomerSessionId?: string | null;
  type: string;
  titleEn: string;
  titleNe?: string;
  messageEn: string;
  messageNe?: string;
  payload?: Record<string, unknown>;
  entityType?: string | null;
  entityId?: string | null;
  dedupKey?: string | null;
}

function mapNotificationRow(r: Record<string, unknown>): NotificationRecord {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(String(r.payload_json ?? '{}'));
  } catch {
    payload = {};
  }

  return {
    id: String(r.id),
    targetRole: r.target_role ? (String(r.target_role) as StaffRole) : null,
    targetStaffId: r.target_staff_id ? String(r.target_staff_id) : null,
    targetCustomerSessionId: r.target_customer_session_id
      ? String(r.target_customer_session_id)
      : null,
    type: String(r.type),
    titleEn: String(r.title_en),
    titleNe: String(r.title_ne ?? ''),
    messageEn: String(r.message_en),
    messageNe: String(r.message_ne ?? ''),
    payload,
    entityType: r.entity_type ? String(r.entity_type) : null,
    entityId: r.entity_id ? String(r.entity_id) : null,
    isRead: Number(r.is_read) === 1,
    readAt: r.read_at ? String(r.read_at) : null,
    createdAt: String(r.created_at),
  };
}

export function emitNotificationToTargets(io: SocketIOServer | null | undefined, record: NotificationRecord): void {
  if (!io) return;
  if (record.targetCustomerSessionId) {
    io.to(`customer:${record.targetCustomerSessionId}`).emit('notification:new', record);
    return;
  }
  if (record.targetStaffId) {
    io.to(`staff:${record.targetStaffId}`).emit('notification:new', record);
    return;
  }
  if (record.targetRole === 'ADMIN') {
    io.to('role:ADMIN').to('role:OWNER').emit('notification:new', record);
    return;
  }
  if (record.targetRole) {
    io.to(`role:${record.targetRole}`).emit('notification:new', record);
  }
}

/**
 * Inserts a persistent notification (deduped if dedupKey is supplied)
 * and emits it solely to the authorized recipient room.
 */
export function createAndEmitNotification(
  db: DatabaseSync,
  io: SocketIOServer | null | undefined,
  input: CreateNotificationInput
): NotificationRecord | null {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const stmt = input.dedupKey
    ? db.prepare(`
        INSERT OR IGNORE INTO notifications (
          id, target_role, target_staff_id, target_customer_session_id,
          type, title_en, title_ne, message_en, message_ne,
          payload_json, entity_type, entity_id, dedup_key, is_read, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
      `)
    : db.prepare(`
        INSERT INTO notifications (
          id, target_role, target_staff_id, target_customer_session_id,
          type, title_en, title_ne, message_en, message_ne,
          payload_json, entity_type, entity_id, dedup_key, is_read, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)
      `);

  const params = input.dedupKey
    ? [
        id,
        input.targetRole ?? null,
        input.targetStaffId ?? null,
        input.targetCustomerSessionId ?? null,
        input.type,
        input.titleEn,
        input.titleNe ?? input.titleEn,
        input.messageEn,
        input.messageNe ?? input.messageEn,
        JSON.stringify(input.payload ?? {}),
        input.entityType ?? null,
        input.entityId ?? null,
        input.dedupKey,
        now,
      ]
    : [
        id,
        input.targetRole ?? null,
        input.targetStaffId ?? null,
        input.targetCustomerSessionId ?? null,
        input.type,
        input.titleEn,
        input.titleNe ?? input.titleEn,
        input.messageEn,
        input.messageNe ?? input.messageEn,
        JSON.stringify(input.payload ?? {}),
        input.entityType ?? null,
        input.entityId ?? null,
        now,
      ];

  const res = stmt.run(...params);
  if (Number(res.changes ?? 0) === 0) {
    return null;
  }

  const row = db
    .prepare('SELECT * FROM notifications WHERE id = ? LIMIT 1')
    .get(id) as Record<string, unknown> | undefined;

  if (!row) return null;
  const record = mapNotificationRow(row);
  emitNotificationToTargets(io, record);
  return record;
}

function buildStaffScopeWhere(staff: { id: string; role: StaffRole }): {
  clause: string;
  params: Array<string>;
} {
  if (staff.role === 'OWNER') {
    return {
      clause: "(target_customer_session_id IS NULL AND (target_staff_id = ? OR (target_staff_id IS NULL AND target_role IN ('OWNER', 'ADMIN'))))",
      params: [staff.id],
    };
  }
  return {
    clause: '(target_customer_session_id IS NULL AND (target_staff_id = ? OR (target_staff_id IS NULL AND target_role = ?)))',
    params: [staff.id, staff.role],
  };
}

export function listStaffNotifications(
  db: DatabaseSync,
  staff: { id: string; role: StaffRole },
  options: { limit?: number; unreadOnly?: boolean } = {}
): { notifications: NotificationRecord[]; unreadCount: number } {
  const scope = buildStaffScopeWhere(staff);
  const limit = Math.min(100, Math.max(1, options.limit ?? 40));

  const rows = db
    .prepare(`
      SELECT *
      FROM notifications
      WHERE ${scope.clause}
      ${options.unreadOnly ? 'AND is_read = 0' : ''}
      ORDER BY created_at DESC
      LIMIT ?
    `)
    .all(...scope.params, limit) as Array<Record<string, unknown>>;

  const unreadRow = db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM notifications
      WHERE ${scope.clause} AND is_read = 0
    `)
    .get(...scope.params) as { cnt: number };

  return {
    notifications: rows.map(mapNotificationRow),
    unreadCount: Number(unreadRow.cnt ?? 0),
  };
}

export function markStaffNotificationRead(
  db: DatabaseSync,
  staff: { id: string; role: StaffRole },
  notificationId: string
): NotificationRecord {
  const existing = db
    .prepare('SELECT * FROM notifications WHERE id = ? LIMIT 1')
    .get(notificationId) as Record<string, unknown> | undefined;

  if (!existing) {
    throw new NotificationDomainError(404, 'Notification not found');
  }

  const scope = buildStaffScopeWhere(staff);
  const owned = db
    .prepare(`SELECT id FROM notifications WHERE id = ? AND ${scope.clause} LIMIT 1`)
    .get(notificationId, ...scope.params) as { id: string } | undefined;

  if (!owned) {
    throw new NotificationDomainError(403, 'Forbidden: you do not have access to this notification');
  }

  const now = new Date().toISOString();
  db.prepare(
    'UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE id = ?'
  ).run(now, notificationId);

  const updated = db
    .prepare('SELECT * FROM notifications WHERE id = ? LIMIT 1')
    .get(notificationId) as Record<string, unknown>;
  return mapNotificationRow(updated);
}

export function markAllStaffNotificationsRead(
  db: DatabaseSync,
  staff: { id: string; role: StaffRole }
): { updatedCount: number } {
  const scope = buildStaffScopeWhere(staff);
  const now = new Date().toISOString();
  const res = db
    .prepare(`
      UPDATE notifications
      SET is_read = 1, read_at = COALESCE(read_at, ?)
      WHERE ${scope.clause} AND is_read = 0
    `)
    .run(now, ...scope.params);
  return { updatedCount: Number(res.changes ?? 0) };
}

export function listCustomerNotifications(
  db: DatabaseSync,
  customerSessionId: string,
  limit = 40
): { notifications: NotificationRecord[]; unreadCount: number } {
  const safeLimit = Math.min(100, Math.max(1, limit));
  const rows = db
    .prepare(`
      SELECT *
      FROM notifications
      WHERE target_customer_session_id = ?
      ORDER BY created_at DESC
      LIMIT ?
    `)
    .all(customerSessionId, safeLimit) as Array<Record<string, unknown>>;

  const unreadRow = db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM notifications
      WHERE target_customer_session_id = ? AND is_read = 0
    `)
    .get(customerSessionId) as { cnt: number };

  return {
    notifications: rows.map(mapNotificationRow),
    unreadCount: Number(unreadRow.cnt ?? 0),
  };
}

export function markCustomerNotificationRead(
  db: DatabaseSync,
  customerSessionId: string,
  notificationId: string
): NotificationRecord {
  const existing = db
    .prepare('SELECT * FROM notifications WHERE id = ? LIMIT 1')
    .get(notificationId) as Record<string, unknown> | undefined;

  if (!existing) {
    throw new NotificationDomainError(404, 'Notification not found');
  }

  if (String(existing.target_customer_session_id ?? '') !== customerSessionId) {
    throw new NotificationDomainError(403, 'Forbidden: you do not have access to this notification');
  }

  const now = new Date().toISOString();
  db.prepare(
    'UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE id = ?'
  ).run(now, notificationId);

  const updated = db
    .prepare('SELECT * FROM notifications WHERE id = ? LIMIT 1')
    .get(notificationId) as Record<string, unknown>;
  return mapNotificationRow(updated);
}

export function markAllCustomerNotificationsRead(
  db: DatabaseSync,
  customerSessionId: string
): { updatedCount: number } {
  const now = new Date().toISOString();
  const res = db
    .prepare(`
      UPDATE notifications
      SET is_read = 1, read_at = COALESCE(read_at, ?)
      WHERE target_customer_session_id = ? AND is_read = 0
    `)
    .run(now, customerSessionId);
  return { updatedCount: Number(res.changes ?? 0) };
}
