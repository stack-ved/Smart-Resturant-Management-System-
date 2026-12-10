import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  PublicReservationStatusView,
  ReservationConfig,
  ReservationRecord,
  ReservationStatus,
  ReservationStatusHistoryEntry,
  StaffRole,
} from '@rms/shared';
import { generateOpaqueToken, hashToken } from '../security/pin.js';
import { recordAuditLog } from './audit.service.js';
import { createAndEmitNotification } from './notification.service.js';
import {
  BusinessTimeError,
  getCurrentBusinessDateCode,
  parseNepalWallClockToUtcMs,
} from '../utils/businessTime.js';

export class ReservationDomainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getReservationConfig(db: DatabaseSync): ReservationConfig {
  const row = db
    .prepare(
      "SELECT reservation_default_duration_minutes, reservation_slot_buffer_minutes FROM restaurant_settings WHERE id = 'default' LIMIT 1"
    )
    .get() as
    | {
        reservation_default_duration_minutes?: number | null;
        reservation_slot_buffer_minutes?: number | null;
      }
    | undefined;

  return {
    defaultDurationMinutes: Number(row?.reservation_default_duration_minutes ?? 90),
    slotBufferMinutes: Number(row?.reservation_slot_buffer_minutes ?? 0),
  };
}

export function parseReservationStartMs(dateStr: string, timeStr: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) || !/^\d{2}:\d{2}$/.test(timeStr.trim())) {
    throw new ReservationDomainError(400, 'Invalid reservation date or time format');
  }
  try {
    return parseNepalWallClockToUtcMs(dateStr, timeStr);
  } catch (err) {
    if (err instanceof BusinessTimeError) {
      throw new ReservationDomainError(400, err.message);
    }
    throw err;
  }
}

function generateReservationNumber(db: DatabaseSync): string {
  const datePart = getCurrentBusinessDateCode();
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM reservations WHERE reservation_number LIKE ?')
    .get(`RSV-${datePart}-%`) as { cnt: number };
  const seq = Number(row.cnt ?? 0) + 1;
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `RSV-${datePart}-${String(seq).padStart(3, '0')}-${suffix}`;
}

function mapReservationRow(r: Record<string, unknown>): ReservationRecord {
  return {
    id: String(r.id),
    reservationNumber: String(r.reservation_number),
    reservationType: String(r.reservation_type) as ReservationRecord['reservationType'],
    tableId: r.table_id ? String(r.table_id) : null,
    tableNumber: r.table_number ? String(r.table_number) : null,
    customerName: String(r.customer_name),
    customerPhone: String(r.customer_phone),
    reservationDate: String(r.reservation_date),
    reservationTime: String(r.reservation_time),
    durationMinutes: Number(r.duration_minutes ?? 90),
    guestCount: Number(r.guest_count),
    occasion: String(r.occasion ?? ''),
    specialNotes: String(r.special_notes ?? ''),
    status: String(r.status) as ReservationStatus,
    reviewedByStaffId: r.reviewed_by_staff_id ? String(r.reviewed_by_staff_id) : null,
    reviewedByStaffName: r.reviewed_by_staff_name ? String(r.reviewed_by_staff_name) : null,
    reviewNote: String(r.review_note ?? ''),
    reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
    cancellationReason: String(r.cancellation_reason ?? ''),
    checkedInAt: r.checked_in_at ? String(r.checked_in_at) : null,
    checkedInByStaffId: r.checked_in_by_staff_id ? String(r.checked_in_by_staff_id) : null,
    checkedInByStaffName: r.checked_in_by_staff_name ? String(r.checked_in_by_staff_name) : null,
    version: Number(r.version ?? 1),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function toPublicReservationView(r: ReservationRecord): PublicReservationStatusView {
  return {
    id: r.id,
    reservationNumber: r.reservationNumber,
    customerName: r.customerName,
    reservationDate: r.reservationDate,
    reservationTime: r.reservationTime,
    durationMinutes: r.durationMinutes,
    guestCount: r.guestCount,
    occasion: r.occasion,
    specialNotes: r.specialNotes,
    status: r.status,
    tableNumber: r.tableNumber,
    reviewNote: r.reviewNote,
    cancellationReason: r.cancellationReason,
    checkedInAt: r.checkedInAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function getReservationById(db: DatabaseSync, id: string): ReservationRecord | null {
  const row = db
    .prepare(`
      SELECT
        r.*,
        t.table_number,
        rs.full_name AS reviewed_by_staff_name,
        cs.full_name AS checked_in_by_staff_name
      FROM reservations r
      LEFT JOIN restaurant_tables t ON t.id = r.table_id
      LEFT JOIN staff rs ON rs.id = r.reviewed_by_staff_id
      LEFT JOIN staff cs ON cs.id = r.checked_in_by_staff_id
      WHERE r.id = ?
      LIMIT 1
    `)
    .get(id) as Record<string, unknown> | undefined;

  return row ? mapReservationRow(row) : null;
}

export function resolveReservationByPublicToken(
  db: DatabaseSync,
  rawToken: string | null | undefined,
  expectedReservationNumber?: string
): ReservationRecord | null {
  if (!rawToken || rawToken.trim().length < 16) return null;
  const tokenHash = hashToken(rawToken.trim());
  const row = db
    .prepare('SELECT id, reservation_number FROM reservations WHERE public_access_token_hash = ? LIMIT 1')
    .get(tokenHash) as { id: string; reservation_number: string } | undefined;
  if (!row) return null;
  if (
    expectedReservationNumber &&
    row.reservation_number.toLowerCase() !== expectedReservationNumber.trim().toLowerCase()
  ) {
    return null;
  }
  return getReservationById(db, row.id);
}

export function listReservations(
  db: DatabaseSync,
  filters: {
    date?: string;
    status?: string;
    customerName?: string;
    phone?: string;
  } = {}
): ReservationRecord[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.date) {
    clauses.push('r.reservation_date = ?');
    params.push(filters.date);
  }
  if (filters.status) {
    clauses.push('r.status = ?');
    params.push(filters.status);
  }
  if (filters.customerName && filters.customerName.trim()) {
    clauses.push('lower(r.customer_name) LIKE ?');
    params.push(`%${filters.customerName.trim().toLowerCase()}%`);
  }
  if (filters.phone && filters.phone.trim()) {
    clauses.push('r.customer_phone LIKE ?');
    params.push(`%${filters.phone.trim()}%`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT
        r.*,
        t.table_number,
        rs.full_name AS reviewed_by_staff_name,
        cs.full_name AS checked_in_by_staff_name
      FROM reservations r
      LEFT JOIN restaurant_tables t ON t.id = r.table_id
      LEFT JOIN staff rs ON rs.id = r.reviewed_by_staff_id
      LEFT JOIN staff cs ON cs.id = r.checked_in_by_staff_id
      ${whereSql}
      ORDER BY
        CASE WHEN r.status = 'PENDING' THEN 0 WHEN r.status = 'APPROVED' THEN 1 ELSE 2 END,
        r.reservation_date ASC,
        r.reservation_time ASC,
        r.created_at DESC
    `)
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapReservationRow);
}

export function listReservationHistory(
  db: DatabaseSync,
  reservationId: string
): ReservationStatusHistoryEntry[] {
  const rows = db
    .prepare(`
      SELECT h.*
      FROM reservation_status_history h
      WHERE h.reservation_id = ?
      ORDER BY h.created_at ASC
    `)
    .all(reservationId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    reservationId: String(r.reservation_id),
    fromStatus: r.from_status ? String(r.from_status) : null,
    toStatus: String(r.to_status),
    actorType: String(r.actor_type) as ReservationStatusHistoryEntry['actorType'],
    actorStaffId: r.actor_staff_id ? String(r.actor_staff_id) : null,
    actorName: String(r.actor_name ?? ''),
    note: String(r.note ?? ''),
    createdAt: String(r.created_at),
  }));
}

function recordReservationHistory(
  db: DatabaseSync,
  input: {
    reservationId: string;
    fromStatus: string | null;
    toStatus: string;
    actorType: 'CUSTOMER' | 'STAFF' | 'SYSTEM';
    actorStaffId?: string | null;
    actorName: string;
    note: string;
    createdAt: string;
  }
): void {
  db.prepare(`
    INSERT INTO reservation_status_history (
      id, reservation_id, from_status, to_status, actor_type, actor_staff_id, actor_name, note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    input.reservationId,
    input.fromStatus,
    input.toStatus,
    input.actorType,
    input.actorStaffId ?? null,
    input.actorName,
    input.note,
    input.createdAt
  );
}

function assertTableEligibleAndAvailable(
  db: DatabaseSync,
  params: {
    tableId: string;
    reservationId: string;
    reservationDate: string;
    reservationTime: string;
    durationMinutes: number;
    overrideConflict: boolean;
    overrideReason: string;
  }
): { tableNumber: string; wasConflictOverridden: boolean } {
  const tableRow = db
    .prepare(`
      SELECT
        t.*,
        (
          SELECT COUNT(*)
          FROM orders o
          WHERE o.table_id = t.id AND o.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED')
        ) AS active_order_count
      FROM restaurant_tables t
      WHERE t.id = ?
      LIMIT 1
    `)
    .get(params.tableId) as Record<string, unknown> | undefined;

  if (!tableRow || Number(tableRow.is_active) !== 1) {
    throw new ReservationDomainError(404, 'Selected table does not exist or is inactive');
  }
  if (String(tableRow.status) === 'MERGED' || tableRow.merged_into_table_id) {
    throw new ReservationDomainError(
      400,
      `Table ${String(tableRow.table_number)} is merged into another table and cannot be assigned directly`
    );
  }

  const tableNumber = String(tableRow.table_number);
  const config = getReservationConfig(db);
  const targetStart = parseReservationStartMs(params.reservationDate, params.reservationTime);
  const targetEnd = targetStart + (params.durationMinutes + config.slotBufferMinutes) * 60_000;

  let conflictMessage: string | null = null;

  // Check immediate physical occupancy if reservation window overlaps with right now (+30m)
  const now = Date.now();
  const isImmediateSlot = targetStart <= now + 30 * 60_000 && targetEnd >= now;
  const activeOrderCount = Number(tableRow.active_order_count ?? 0);
  if (isImmediateSlot && (String(tableRow.status) === 'OCCUPIED' || activeOrderCount > 0)) {
    conflictMessage = `Table ${tableNumber} is currently occupied for active dine-in service`;
  }

  // Check overlapping APPROVED reservations already assigned to this table
  if (!conflictMessage) {
    const existingApproved = db
      .prepare(`
        SELECT id, reservation_number, reservation_date, reservation_time, duration_minutes
        FROM reservations
        WHERE table_id = ?
          AND id != ?
          AND status = 'APPROVED'
      `)
      .all(params.tableId, params.reservationId) as Array<{
      id: string;
      reservation_number: string;
      reservation_date: string;
      reservation_time: string;
      duration_minutes: number;
    }>;

    for (const other of existingApproved) {
      const otherStart = parseReservationStartMs(other.reservation_date, other.reservation_time);
      const otherEnd =
        otherStart + (Number(other.duration_minutes ?? config.defaultDurationMinutes) + config.slotBufferMinutes) * 60_000;
      if (targetStart < otherEnd && targetEnd > otherStart) {
        conflictMessage = `Table ${tableNumber} already has an approved overlapping reservation (${other.reservation_number} at ${other.reservation_date} ${other.reservation_time})`;
        break;
      }
    }
  }

  if (conflictMessage) {
    if (!params.overrideConflict) {
      throw new ReservationDomainError(409, conflictMessage);
    }
    if (params.overrideReason.trim().length < 3) {
      throw new ReservationDomainError(
        400,
        'An explicit override reason (min 3 characters) is required to override a table conflict'
      );
    }
    return { tableNumber, wasConflictOverridden: true };
  }

  return { tableNumber, wasConflictOverridden: false };
}

function emitReservationEvent(
  io: SocketIOServer,
  eventName:
    | 'reservation:created'
    | 'reservation:updated'
    | 'reservation:approved'
    | 'reservation:rejected'
    | 'reservation:cancelled'
    | 'reservation:table-assigned',
  reservation: ReservationRecord
): void {
  io.to('role:OWNER').to('role:ADMIN').emit(eventName, reservation);
  io.to(`reservation:${reservation.id}`).emit(eventName, toPublicReservationView(reservation));
}

export function createPublicReservation(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    clientMutationId?: string;
    customerName: string;
    customerPhone: string;
    reservationDate: string;
    reservationTime: string;
    guestCount: number;
    occasion: string;
    specialNotes: string;
  }
): { reservation: PublicReservationStatusView; accessToken: string | null; duplicate: boolean } {
  if (input.clientMutationId) {
    const existing = db
      .prepare('SELECT id FROM reservations WHERE client_mutation_id = ? LIMIT 1')
      .get(input.clientMutationId) as { id: string } | undefined;
    if (existing) {
      const rec = getReservationById(db, existing.id)!;
      return {
        reservation: toPublicReservationView(rec),
        accessToken: null,
        duplicate: true,
      };
    }
  }

  const startMs = parseReservationStartMs(input.reservationDate, input.reservationTime);
  if (startMs < Date.now() - 60_000) {
    throw new ReservationDomainError(400, 'Reservations cannot be submitted for past dates or times');
  }

  const config = getReservationConfig(db);
  const id = crypto.randomUUID();
  const rawAccessToken = `rsv_${generateOpaqueToken(24)}`;
  const tokenHash = hashToken(rawAccessToken);
  const now = new Date().toISOString();
  const effectiveMutationId = input.clientMutationId ?? crypto.randomUUID();

  let reservationNumber = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    reservationNumber = generateReservationNumber(db);

    db.prepare(`
      INSERT INTO reservations (
        id, reservation_number, reservation_type, table_id, customer_name, customer_phone,
        reservation_date, reservation_time, duration_minutes, guest_count, occasion, special_notes,
        status, client_mutation_id, public_access_token_hash, version, created_at, updated_at
      ) VALUES (?, ?, 'ONLINE', NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, 1, ?, ?)
    `).run(
      id,
      reservationNumber,
      input.customerName,
      input.customerPhone,
      input.reservationDate,
      input.reservationTime,
      config.defaultDurationMinutes,
      input.guestCount,
      input.occasion,
      input.specialNotes,
      effectiveMutationId,
      tokenHash,
      now,
      now
    );

    recordReservationHistory(db, {
      reservationId: id,
      fromStatus: null,
      toStatus: 'PENDING',
      actorType: 'CUSTOMER',
      actorName: input.customerName,
      note: 'Online reservation submitted — awaiting restaurant approval',
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const created = getReservationById(db, id)!;
  recordAuditLog(db, {
    actorStaffId: null,
    actorRole: null,
    action: 'RESERVATION_SUBMITTED',
    entityType: 'reservation',
    entityId: id,
    details: {
      reservationNumber: created.reservationNumber,
      reservationDate: created.reservationDate,
      reservationTime: created.reservationTime,
      guestCount: created.guestCount,
    },
  });

  emitReservationEvent(io, 'reservation:created', created);

  for (const role of ['ADMIN', 'WAITER'] as const) {
    createAndEmitNotification(db, io, {
      targetRole: role,
      type: 'RESERVATION_CREATED',
      titleEn: `New Reservation (${created.reservationNumber})`,
      titleNe: `नयाँ टेबल बुकिङ (${created.reservationNumber})`,
      messageEn: `${created.customerName} (${created.guestCount} guests) for ${created.reservationDate} at ${created.reservationTime}.`,
      messageNe: `${created.customerName} (${created.guestCount} पाहुना) - ${created.reservationDate} ${created.reservationTime}`,
      payload: {
        reservationId: created.id,
        reservationNumber: created.reservationNumber,
        reservationDate: created.reservationDate,
        reservationTime: created.reservationTime,
      },
      entityType: 'reservation',
      entityId: created.id,
      dedupKey: `res_created:${created.id}:${role}`,
    });
  }

  return {
    reservation: toPublicReservationView(created),
    accessToken: rawAccessToken,
    duplicate: false,
  };
}

export function approveReservation(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    tableId: string;
    durationMinutes?: number;
    note: string;
    overrideConflict: boolean;
    overrideReason: string;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): ReservationRecord {
  const now = new Date().toISOString();
  let overrideUsed = false;
  let tableNumber = '';
  let previousStatus = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    previousStatus = String(existing.status);
    if (previousStatus !== 'PENDING') {
      throw new ReservationDomainError(
        409,
        `Only PENDING reservations can be approved (current status: ${previousStatus})`
      );
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    const durationMinutes =
      input.durationMinutes ?? Number(existing.duration_minutes ?? getReservationConfig(db).defaultDurationMinutes);

    const avail = assertTableEligibleAndAvailable(db, {
      tableId: input.tableId,
      reservationId: input.reservationId,
      reservationDate: String(existing.reservation_date),
      reservationTime: String(existing.reservation_time),
      durationMinutes,
      overrideConflict: input.overrideConflict,
      overrideReason: input.overrideReason,
    });
    overrideUsed = avail.wasConflictOverridden;
    tableNumber = avail.tableNumber;

    db.prepare(`
      UPDATE reservation_table_assignments
      SET is_active = 0, released_at = ?
      WHERE reservation_id = ? AND is_active = 1
    `).run(now, input.reservationId);

    db.prepare(`
      INSERT INTO reservation_table_assignments (
        id, reservation_id, table_id, assigned_by_staff_id, is_override, override_reason, is_active, assigned_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      crypto.randomUUID(),
      input.reservationId,
      input.tableId,
      input.staffId,
      overrideUsed ? 1 : 0,
      overrideUsed ? input.overrideReason.trim() : '',
      now
    );

    const upd = db
      .prepare(`
        UPDATE reservations
        SET status = 'APPROVED',
            table_id = ?,
            duration_minutes = ?,
            reviewed_by_staff_id = ?,
            review_note = ?,
            reviewed_at = ?,
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND status = 'PENDING' AND version = ?
      `)
      .run(
        input.tableId,
        durationMinutes,
        input.staffId,
        input.note.trim(),
        now,
        now,
        input.reservationId,
        Number(existing.version ?? 1)
      );

    if (upd.changes === 0) {
      throw new ReservationDomainError(409, 'Concurrent modification detected while approving reservation');
    }

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: previousStatus,
      toStatus: 'APPROVED',
      actorType: 'STAFF',
      actorStaffId: input.staffId,
      actorName: input.staffName,
      note: overrideUsed
        ? `Approved & assigned Table ${tableNumber} (Conflict Overridden: ${input.overrideReason.trim()})`
        : input.note.trim() || `Approved & assigned Table ${tableNumber}`,
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: overrideUsed ? 'RESERVATION_CONFLICT_OVERRIDDEN' : 'RESERVATION_APPROVED',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: {
      reservationNumber: updated.reservationNumber,
      tableNumber,
      overrideUsed,
      overrideReason: overrideUsed ? input.overrideReason.trim() : undefined,
      note: input.note.trim(),
    },
  });

  emitReservationEvent(io, 'reservation:approved', updated);
  return updated;
}

export function rejectReservation(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    reason: string;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): ReservationRecord {
  if (input.reason.trim().length < 3) {
    throw new ReservationDomainError(400, 'Rejection reason is required (min 3 characters)');
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    if (String(existing.status) !== 'PENDING') {
      throw new ReservationDomainError(
        409,
        `Only PENDING reservations can be rejected (current status: ${String(existing.status)})`
      );
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    db.prepare(`
      UPDATE reservations
      SET status = 'REJECTED',
          table_id = NULL,
          reviewed_by_staff_id = ?,
          review_note = ?,
          reviewed_at = ?,
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(input.staffId, input.reason.trim(), now, now, input.reservationId);

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: 'PENDING',
      toStatus: 'REJECTED',
      actorType: 'STAFF',
      actorStaffId: input.staffId,
      actorName: input.staffName,
      note: input.reason.trim(),
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'RESERVATION_REJECTED',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: {
      reservationNumber: updated.reservationNumber,
      reason: input.reason.trim(),
    },
  });

  emitReservationEvent(io, 'reservation:rejected', updated);
  return updated;
}

export function assignReservationTable(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    tableId: string;
    overrideConflict: boolean;
    overrideReason: string;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): ReservationRecord {
  const now = new Date().toISOString();
  let overrideUsed = false;
  let tableNumber = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    const status = String(existing.status);
    if (status !== 'APPROVED') {
      throw new ReservationDomainError(
        400,
        'Table assignment can only be changed on APPROVED reservations'
      );
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    const avail = assertTableEligibleAndAvailable(db, {
      tableId: input.tableId,
      reservationId: input.reservationId,
      reservationDate: String(existing.reservation_date),
      reservationTime: String(existing.reservation_time),
      durationMinutes: Number(existing.duration_minutes ?? 90),
      overrideConflict: input.overrideConflict,
      overrideReason: input.overrideReason,
    });
    overrideUsed = avail.wasConflictOverridden;
    tableNumber = avail.tableNumber;

    db.prepare(`
      UPDATE reservation_table_assignments
      SET is_active = 0, released_at = ?
      WHERE reservation_id = ? AND is_active = 1
    `).run(now, input.reservationId);

    db.prepare(`
      INSERT INTO reservation_table_assignments (
        id, reservation_id, table_id, assigned_by_staff_id, is_override, override_reason, is_active, assigned_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
    `).run(
      crypto.randomUUID(),
      input.reservationId,
      input.tableId,
      input.staffId,
      overrideUsed ? 1 : 0,
      overrideUsed ? input.overrideReason.trim() : '',
      now
    );

    db.prepare(`
      UPDATE reservations
      SET table_id = ?, version = version + 1, updated_at = ?
      WHERE id = ?
    `).run(input.tableId, now, input.reservationId);

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: status,
      toStatus: 'TABLE_ASSIGNED',
      actorType: 'STAFF',
      actorStaffId: input.staffId,
      actorName: input.staffName,
      note: overrideUsed
        ? `Table reassigned to ${tableNumber} (Conflict Overridden: ${input.overrideReason.trim()})`
        : `Table assigned to ${tableNumber}`,
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: overrideUsed ? 'RESERVATION_CONFLICT_OVERRIDDEN' : 'RESERVATION_TABLE_ASSIGNED',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: {
      reservationNumber: updated.reservationNumber,
      tableNumber,
      overrideUsed,
      overrideReason: overrideUsed ? input.overrideReason.trim() : undefined,
    },
  });

  emitReservationEvent(io, 'reservation:table-assigned', updated);
  return updated;
}

export function updateReservationDetails(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    customerName?: string;
    customerPhone?: string;
    reservationDate?: string;
    reservationTime?: string;
    guestCount?: number;
    occasion?: string;
    specialNotes?: string;
    durationMinutes?: number;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): ReservationRecord {
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    const status = String(existing.status);
    if (status === 'REJECTED' || status === 'CANCELLED' || status === 'COMPLETED') {
      throw new ReservationDomainError(400, `Cannot modify a ${status.toLowerCase()} reservation`);
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    const nextDate = input.reservationDate ?? String(existing.reservation_date);
    const nextTime = input.reservationTime ?? String(existing.reservation_time);
    const nextDuration = input.durationMinutes ?? Number(existing.duration_minutes ?? 90);
    parseReservationStartMs(nextDate, nextTime);

    if (
      status === 'APPROVED' &&
      existing.table_id &&
      (input.reservationDate !== undefined ||
        input.reservationTime !== undefined ||
        input.durationMinutes !== undefined)
    ) {
      assertTableEligibleAndAvailable(db, {
        tableId: String(existing.table_id),
        reservationId: input.reservationId,
        reservationDate: nextDate,
        reservationTime: nextTime,
        durationMinutes: nextDuration,
        overrideConflict: false,
        overrideReason: '',
      });
    }

    db.prepare(`
      UPDATE reservations
      SET customer_name = ?,
          customer_phone = ?,
          reservation_date = ?,
          reservation_time = ?,
          guest_count = ?,
          occasion = ?,
          special_notes = ?,
          duration_minutes = ?,
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(
      input.customerName ?? String(existing.customer_name),
      input.customerPhone ?? String(existing.customer_phone),
      nextDate,
      nextTime,
      input.guestCount ?? Number(existing.guest_count),
      input.occasion ?? String(existing.occasion ?? ''),
      input.specialNotes ?? String(existing.special_notes ?? ''),
      nextDuration,
      now,
      input.reservationId
    );

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: status,
      toStatus: 'DETAILS_UPDATED',
      actorType: 'STAFF',
      actorStaffId: input.staffId,
      actorName: input.staffName,
      note: `Updated details (${nextDate} ${nextTime}, ${input.guestCount ?? Number(existing.guest_count)} guests)`,
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'RESERVATION_UPDATED',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: {
      reservationNumber: updated.reservationNumber,
      reservationDate: updated.reservationDate,
      reservationTime: updated.reservationTime,
      guestCount: updated.guestCount,
    },
  });

  emitReservationEvent(io, 'reservation:updated', updated);
  return updated;
}

export function cancelReservation(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    reason: string;
    expectedVersion?: number;
    actorType: 'CUSTOMER' | 'STAFF';
    staffId?: string | null;
    staffRole?: StaffRole | null;
    actorName: string;
  }
): ReservationRecord {
  if (input.reason.trim().length < 3) {
    throw new ReservationDomainError(400, 'Cancellation reason is required (min 3 characters)');
  }

  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    const status = String(existing.status);
    if (status !== 'PENDING' && status !== 'APPROVED') {
      throw new ReservationDomainError(409, `Cannot cancel a ${status.toLowerCase()} reservation`);
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    db.prepare(`
      UPDATE reservation_table_assignments
      SET is_active = 0, released_at = ?
      WHERE reservation_id = ? AND is_active = 1
    `).run(now, input.reservationId);

    db.prepare(`
      UPDATE reservations
      SET status = 'CANCELLED',
          cancellation_reason = ?,
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(input.reason.trim(), now, input.reservationId);

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: status,
      toStatus: 'CANCELLED',
      actorType: input.actorType,
      actorStaffId: input.staffId ?? null,
      actorName: input.actorName,
      note: input.reason.trim(),
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId ?? null,
    actorRole: input.staffRole ?? null,
    action: 'RESERVATION_CANCELLED',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: {
      reservationNumber: updated.reservationNumber,
      actorType: input.actorType,
      reason: input.reason.trim(),
    },
  });

  emitReservationEvent(io, 'reservation:cancelled', updated);
  return updated;
}

export function checkInReservation(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    tableId?: string;
    overrideConflict: boolean;
    overrideReason: string;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): ReservationRecord {
  if (input.overrideConflict && input.staffRole !== 'OWNER' && input.staffRole !== 'ADMIN') {
    throw new ReservationDomainError(403, 'Only Owner or Admin can override table conflicts');
  }

  const now = new Date().toISOString();
  let targetTableId = '';
  let tableNumber = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    if (String(existing.status) !== 'APPROVED') {
      throw new ReservationDomainError(400, 'Only APPROVED reservations can be checked in');
    }
    if (existing.checked_in_at) {
      throw new ReservationDomainError(409, 'This reservation is already checked in');
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    targetTableId = input.tableId ?? (existing.table_id ? String(existing.table_id) : '');
    if (!targetTableId) {
      throw new ReservationDomainError(400, 'An available table must be selected for check-in');
    }

    const tblRow = db
      .prepare(`
        SELECT t.*,
          (
            SELECT COUNT(*) FROM orders o
            WHERE o.table_id = t.id AND o.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED')
          ) AS active_order_count
        FROM restaurant_tables t
        WHERE t.id = ? LIMIT 1
      `)
      .get(targetTableId) as Record<string, unknown> | undefined;

    if (!tblRow || Number(tblRow.is_active) !== 1) {
      throw new ReservationDomainError(404, 'Selected table is missing or inactive');
    }
    if (String(tblRow.status) === 'MERGED' || tblRow.merged_into_table_id) {
      throw new ReservationDomainError(400, 'Cannot check in to a merged child table');
    }

    tableNumber = String(tblRow.table_number);
    const hasActiveConflict =
      String(tblRow.status) === 'OCCUPIED' || Number(tblRow.active_order_count ?? 0) > 0;

    if (hasActiveConflict) {
      if (!input.overrideConflict) {
        throw new ReservationDomainError(
          409,
          `Table ${tableNumber} is currently occupied; select another available table`
        );
      }
      if (input.overrideReason.trim().length < 3) {
        throw new ReservationDomainError(400, 'Override reason is required (min 3 characters)');
      }
    }

    if (existing.table_id !== targetTableId) {
      db.prepare(`
        UPDATE reservation_table_assignments
        SET is_active = 0, released_at = ?
        WHERE reservation_id = ? AND is_active = 1
      `).run(now, input.reservationId);

      db.prepare(`
        INSERT INTO reservation_table_assignments (
          id, reservation_id, table_id, assigned_by_staff_id, is_override, override_reason, is_active, assigned_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, ?)
      `).run(
        crypto.randomUUID(),
        input.reservationId,
        targetTableId,
        input.staffId,
        hasActiveConflict ? 1 : 0,
        hasActiveConflict ? input.overrideReason.trim() : '',
        now
      );
    }

    // Do NOT auto-create orders or mark reservation COMPLETED upon arrival.
    db.prepare(`
      UPDATE reservations
      SET table_id = ?,
          checked_in_at = ?,
          checked_in_by_staff_id = ?,
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(targetTableId, now, input.staffId, now, input.reservationId);

    db.prepare(`
      UPDATE restaurant_tables
      SET status = 'OCCUPIED',
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(now, targetTableId);

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: 'APPROVED',
      toStatus: 'CHECKED_IN',
      actorType: 'STAFF',
      actorStaffId: input.staffId,
      actorName: input.staffName,
      note: `Arriving guest checked in at Table ${tableNumber}`,
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'RESERVATION_CHECKED_IN',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: {
      reservationNumber: updated.reservationNumber,
      tableId: targetTableId,
      tableNumber,
    },
  });

  emitReservationEvent(io, 'reservation:updated', updated);
  io.to('role:OWNER').to('role:ADMIN').to('role:WAITER').emit('table:updated', {
    tableId: targetTableId,
    status: 'OCCUPIED',
  });
  return updated;
}

export function completeReservation(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    reservationId: string;
    note?: string;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): ReservationRecord {
  const now = new Date().toISOString();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const existing = db
      .prepare('SELECT * FROM reservations WHERE id = ? LIMIT 1')
      .get(input.reservationId) as Record<string, unknown> | undefined;

    if (!existing) {
      throw new ReservationDomainError(404, 'Reservation not found');
    }
    if (String(existing.status) !== 'APPROVED') {
      throw new ReservationDomainError(400, 'Only APPROVED reservations can be marked completed');
    }
    if (
      input.expectedVersion !== undefined &&
      Number(existing.version ?? 1) !== input.expectedVersion
    ) {
      throw new ReservationDomainError(409, 'Reservation was updated concurrently');
    }

    db.prepare(`
      UPDATE reservation_table_assignments
      SET is_active = 0, released_at = ?
      WHERE reservation_id = ? AND is_active = 1
    `).run(now, input.reservationId);

    db.prepare(`
      UPDATE reservations
      SET status = 'COMPLETED',
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(now, input.reservationId);

    recordReservationHistory(db, {
      reservationId: input.reservationId,
      fromStatus: 'APPROVED',
      toStatus: 'COMPLETED',
      actorType: 'STAFF',
      actorStaffId: input.staffId,
      actorName: input.staffName,
      note: input.note?.trim() || 'Reservation completed',
      createdAt: now,
    });

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getReservationById(db, input.reservationId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'RESERVATION_COMPLETED',
    entityType: 'reservation',
    entityId: input.reservationId,
    details: { reservationNumber: updated.reservationNumber },
  });

  emitReservationEvent(io, 'reservation:updated', updated);
  return updated;
}

export function getUpcomingReservationsByTable(db: DatabaseSync): Map<
  string,
  {
    id: string;
    reservationNumber: string;
    customerName: string;
    reservationDate: string;
    reservationTime: string;
    guestCount: number;
    checkedInAt: string | null;
    isImminentArrival: boolean;
  }
> {
  const rows = db
    .prepare(`
      SELECT id, reservation_number, table_id, customer_name, reservation_date, reservation_time, duration_minutes, guest_count, checked_in_at
      FROM reservations
      WHERE status = 'APPROVED' AND table_id IS NOT NULL AND checked_in_at IS NULL
      ORDER BY reservation_date ASC, reservation_time ASC
    `)
    .all() as Array<{
    id: string;
    reservation_number: string;
    table_id: string;
    customer_name: string;
    reservation_date: string;
    reservation_time: string;
    duration_minutes: number;
    guest_count: number;
    checked_in_at: string | null;
  }>;

  const map = new Map<
    string,
    {
      id: string;
      reservationNumber: string;
      customerName: string;
      reservationDate: string;
      reservationTime: string;
      guestCount: number;
      checkedInAt: string | null;
      isImminentArrival: boolean;
    }
  >();

  const now = Date.now();
  const config = getReservationConfig(db);

  for (const r of rows) {
    let startMs = 0;
    try {
      startMs = parseReservationStartMs(r.reservation_date, r.reservation_time);
    } catch {
      continue;
    }
    const endMs = startMs + Number(r.duration_minutes ?? config.defaultDurationMinutes) * 60_000;
    if (endMs < now - 15 * 60_000) {
      // Skip stale past slots without deleting DB history
      continue;
    }

    if (!map.has(r.table_id)) {
      const isImminentArrival = startMs - 60 * 60_000 <= now && endMs >= now;
      map.set(r.table_id, {
        id: r.id,
        reservationNumber: r.reservation_number,
        customerName: r.customer_name,
        reservationDate: r.reservation_date,
        reservationTime: r.reservation_time,
        guestCount: Number(r.guest_count),
        checkedInAt: r.checked_in_at,
        isImminentArrival,
      });
    }
  }

  return map;
}
