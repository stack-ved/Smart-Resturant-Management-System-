import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  IngredientRecord,
  InventoryMovementRecord,
  InventoryMovementType,
  LowStockAlertRecord,
  StaffRole,
  SyncConflictDetail,
} from '@rms/shared';
import { recordAuditLog } from './audit.service.js';
import { recordIdempotentMutation } from './idempotency.service.js';
import { createAndEmitNotification } from './notification.service.js';

export class InventoryDomainError extends Error {
  status: number;
  conflict?: SyncConflictDetail;
  constructor(status: number, message: string, conflict?: SyncConflictDetail) {
    super(message);
    this.status = status;
    this.conflict = conflict;
  }
}

function roundQty(qty: number): number {
  return Math.round((qty + Number.EPSILON) * 1000) / 1000;
}

function mapIngredientRow(r: Record<string, unknown>): IngredientRecord {
  const currentQuantity = roundQty(Number(r.current_quantity ?? 0));
  const minThreshold = roundQty(Number(r.min_threshold ?? 0));
  const isActive = Number(r.is_active) === 1;
  return {
    id: String(r.id),
    nameEn: String(r.name_en),
    nameNe: String(r.name_ne ?? ''),
    unit: String(r.unit),
    currentQuantity,
    minThreshold,
    isActive,
    isLowStock: isActive && currentQuantity <= minThreshold,
    notes: String(r.notes ?? ''),
    version: Number(r.version ?? 1),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapMovementRow(r: Record<string, unknown>): InventoryMovementRecord {
  return {
    id: String(r.id),
    ingredientId: String(r.ingredient_id),
    ingredientNameEn: r.ingredient_name_en ? String(r.ingredient_name_en) : undefined,
    ingredientNameNe: r.ingredient_name_ne ? String(r.ingredient_name_ne) : undefined,
    unit: r.unit ? String(r.unit) : undefined,
    movementType: String(r.movement_type ?? 'CORRECTION') as InventoryMovementType,
    deltaQuantity: roundQty(Number(r.delta_quantity ?? 0)),
    previousQuantity: roundQty(Number(r.previous_quantity ?? 0)),
    newQuantity: roundQty(Number(r.new_quantity ?? 0)),
    reason: String(r.reason ?? ''),
    actorStaffId: r.actor_staff_id ? String(r.actor_staff_id) : null,
    actorStaffName: r.actor_staff_name ? String(r.actor_staff_name) : null,
    createdAt: String(r.created_at),
  };
}

function mapAlertRow(r: Record<string, unknown>): LowStockAlertRecord {
  return {
    id: String(r.id),
    ingredientId: String(r.ingredient_id),
    ingredientNameEn: String(r.name_en ?? ''),
    ingredientNameNe: String(r.name_ne ?? ''),
    unit: String(r.unit ?? ''),
    currentQuantity: roundQty(Number(r.current_quantity ?? 0)),
    thresholdQuantity: roundQty(Number(r.threshold_quantity ?? 0)),
    triggeredQuantity: roundQty(Number(r.triggered_quantity ?? 0)),
    status: String(r.status) as 'ACTIVE' | 'RESOLVED',
    triggeredAt: String(r.triggered_at),
    resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
    updatedAt: String(r.updated_at),
  };
}

function syncLowStockAlertInTx(
  db: DatabaseSync,
  ingredientId: string,
  isActive: boolean,
  currentQty: number,
  minThreshold: number,
  now: string
): { newAlertId: string | null } {
  const existingActive = db
    .prepare("SELECT id FROM low_stock_alerts WHERE ingredient_id = ? AND status = 'ACTIVE' LIMIT 1")
    .get(ingredientId) as { id: string } | undefined;

  if (isActive && currentQty <= minThreshold) {
    if (existingActive) {
      db.prepare('UPDATE low_stock_alerts SET updated_at = ? WHERE id = ?').run(now, existingActive.id);
      return { newAlertId: null };
    }
    const alertId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO low_stock_alerts (
        id, ingredient_id, status, triggered_quantity, threshold_quantity, triggered_at, updated_at
      ) VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?)
    `).run(alertId, ingredientId, currentQty, minThreshold, now, now);
    return { newAlertId: alertId };
  }

  if (existingActive) {
    db.prepare(`
      UPDATE low_stock_alerts
      SET status = 'RESOLVED', resolved_at = ?, updated_at = ?
      WHERE id = ? AND status = 'ACTIVE'
    `).run(now, now, existingActive.id);
  }
  return { newAlertId: null };
}

function notifyLowStockAlert(
  db: DatabaseSync,
  io: SocketIOServer,
  alertId: string,
  ing: IngredientRecord
): void {
  createAndEmitNotification(db, io, {
    targetRole: 'ADMIN',
    type: 'LOW_STOCK_ALERT',
    titleEn: `Low Stock: ${ing.nameEn}`,
    titleNe: `कम स्टक: ${ing.nameNe || ing.nameEn}`,
    messageEn: `${ing.nameEn} is at ${ing.currentQuantity} ${ing.unit} (threshold: ${ing.minThreshold} ${ing.unit}).`,
    messageNe: `${ing.nameNe || ing.nameEn} हाल ${ing.currentQuantity} ${ing.unit} मात्र बाँकी छ (न्यूनतम सीमा: ${ing.minThreshold} ${ing.unit})।`,
    payload: {
      alertId,
      ingredientId: ing.id,
      currentQuantity: ing.currentQuantity,
      minThreshold: ing.minThreshold,
      unit: ing.unit,
    },
    entityType: 'ingredient',
    entityId: ing.id,
    dedupKey: `low_stock:${alertId}`,
  });
}

export function listIngredients(
  db: DatabaseSync,
  filters: { search?: string; activeOnly?: boolean; lowStockOnly?: boolean } = {}
): IngredientRecord[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.activeOnly) {
    clauses.push('is_active = 1');
  }
  if (filters.lowStockOnly) {
    clauses.push('is_active = 1 AND current_quantity <= min_threshold');
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push('(lower(name_en) LIKE ? OR lower(name_ne) LIKE ? OR lower(unit) LIKE ?)');
    params.push(q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM ingredients ${whereSql} ORDER BY is_active DESC, name_en ASC`)
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapIngredientRow);
}

export function getIngredientById(db: DatabaseSync, id: string): IngredientRecord | null {
  const row = db
    .prepare('SELECT * FROM ingredients WHERE id = ? LIMIT 1')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapIngredientRow(row) : null;
}

export function listInventoryMovements(
  db: DatabaseSync,
  options: { ingredientId?: string; limit?: number } = {}
): InventoryMovementRecord[] {
  const limit = Math.min(200, Math.max(1, options.limit ?? 80));
  const rows = (
    options.ingredientId
      ? db
          .prepare(`
            SELECT m.*, i.name_en AS ingredient_name_en, i.name_ne AS ingredient_name_ne,
                   i.unit, s.full_name AS actor_staff_name
            FROM inventory_movements m
            JOIN ingredients i ON i.id = m.ingredient_id
            LEFT JOIN staff s ON s.id = m.actor_staff_id
            WHERE m.ingredient_id = ?
            ORDER BY m.created_at DESC
            LIMIT ?
          `)
          .all(options.ingredientId, limit)
      : db
          .prepare(`
            SELECT m.*, i.name_en AS ingredient_name_en, i.name_ne AS ingredient_name_ne,
                   i.unit, s.full_name AS actor_staff_name
            FROM inventory_movements m
            JOIN ingredients i ON i.id = m.ingredient_id
            LEFT JOIN staff s ON s.id = m.actor_staff_id
            ORDER BY m.created_at DESC
            LIMIT ?
          `)
          .all(limit)
  ) as Array<Record<string, unknown>>;

  return rows.map(mapMovementRow);
}

export function listLowStockAlerts(
  db: DatabaseSync,
  status?: 'ACTIVE' | 'RESOLVED'
): LowStockAlertRecord[] {
  const rows = (
    status
      ? db
          .prepare(`
            SELECT a.*, i.name_en, i.name_ne, i.unit, i.current_quantity
            FROM low_stock_alerts a
            JOIN ingredients i ON i.id = a.ingredient_id
            WHERE a.status = ?
            ORDER BY a.triggered_at DESC
            LIMIT 100
          `)
          .all(status)
      : db
          .prepare(`
            SELECT a.*, i.name_en, i.name_ne, i.unit, i.current_quantity
            FROM low_stock_alerts a
            JOIN ingredients i ON i.id = a.ingredient_id
            ORDER BY CASE WHEN a.status = 'ACTIVE' THEN 0 ELSE 1 END, a.triggered_at DESC
            LIMIT 100
          `)
          .all()
  ) as Array<Record<string, unknown>>;

  return rows.map(mapAlertRow);
}

export function createIngredient(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    nameEn: string;
    nameNe: string;
    unit: string;
    currentQuantity: number;
    minThreshold: number;
    isActive: boolean;
    notes: string;
    staffId: string;
    staffRole: StaffRole;
  }
): IngredientRecord {
  const dup = db
    .prepare('SELECT id FROM ingredients WHERE lower(name_en) = lower(?) LIMIT 1')
    .get(input.nameEn.trim()) as { id: string } | undefined;
  if (dup) {
    throw new InventoryDomainError(409, `Ingredient "${input.nameEn.trim()}" already exists`);
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const initialQty = roundQty(input.currentQuantity);
  const threshold = roundQty(input.minThreshold);
  let newAlertId: string | null = null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(`
      INSERT INTO ingredients (
        id, name_en, name_ne, unit, current_quantity, min_threshold, is_active,
        notes, updated_by_staff_id, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      id,
      input.nameEn.trim(),
      input.nameNe.trim(),
      input.unit.trim(),
      initialQty,
      threshold,
      input.isActive ? 1 : 0,
      input.notes.trim(),
      input.staffId,
      now,
      now
    );

    if (initialQty > 0) {
      db.prepare(`
        INSERT INTO inventory_movements (
          id, ingredient_id, movement_type, delta_quantity, previous_quantity,
          new_quantity, reason, actor_staff_id, created_at
        ) VALUES (?, ?, 'ADDITION', ?, 0, ?, 'Initial opening stock', ?, ?)
      `).run(crypto.randomUUID(), id, initialQty, initialQty, input.staffId, now);
    }

    const synced = syncLowStockAlertInTx(db, id, input.isActive, initialQty, threshold, now);
    newAlertId = synced.newAlertId;

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const created = getIngredientById(db, id)!;

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'INGREDIENT_CREATED',
    entityType: 'ingredient',
    entityId: id,
    details: {
      nameEn: created.nameEn,
      unit: created.unit,
      currentQuantity: created.currentQuantity,
      minThreshold: created.minThreshold,
    },
  });

  if (newAlertId) {
    notifyLowStockAlert(db, io, newAlertId, created);
  }
  io.to('role:OWNER').to('role:ADMIN').emit('inventory:updated', { ingredient: created });
  return created;
}

export function updateIngredient(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    id: string;
    nameEn?: string;
    nameNe?: string;
    unit?: string;
    minThreshold?: number;
    isActive?: boolean;
    notes?: string;
    expectedVersion?: number;
    staffId: string;
    staffRole: StaffRole;
  }
): IngredientRecord {
  const existing = getIngredientById(db, input.id);
  if (!existing) {
    throw new InventoryDomainError(404, 'Ingredient not found');
  }
  if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
    throw new InventoryDomainError(409, 'Ingredient was modified concurrently. Please refresh.');
  }

  const nextNameEn = input.nameEn !== undefined ? input.nameEn.trim() : existing.nameEn;
  const dup = db
    .prepare('SELECT id FROM ingredients WHERE lower(name_en) = lower(?) AND id != ? LIMIT 1')
    .get(nextNameEn, input.id) as { id: string } | undefined;
  if (dup) {
    throw new InventoryDomainError(409, `Another ingredient named "${nextNameEn}" already exists`);
  }

  const nextNameNe = input.nameNe !== undefined ? input.nameNe.trim() : existing.nameNe;
  const nextUnit = input.unit !== undefined ? input.unit.trim() : existing.unit;
  const nextThreshold =
    input.minThreshold !== undefined ? roundQty(input.minThreshold) : existing.minThreshold;
  const nextActive = input.isActive !== undefined ? input.isActive : existing.isActive;
  const nextNotes = input.notes !== undefined ? input.notes.trim() : existing.notes;
  const now = new Date().toISOString();

  let newAlertId: string | null = null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const res = db
      .prepare(`
        UPDATE ingredients
        SET name_en = ?, name_ne = ?, unit = ?, min_threshold = ?, is_active = ?,
            notes = ?, updated_by_staff_id = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND version = ?
      `)
      .run(
        nextNameEn,
        nextNameNe,
        nextUnit,
        nextThreshold,
        nextActive ? 1 : 0,
        nextNotes,
        input.staffId,
        now,
        input.id,
        existing.version
      );

    if (res.changes === 0) {
      throw new InventoryDomainError(409, 'Ingredient was modified concurrently. Please refresh.');
    }

    const synced = syncLowStockAlertInTx(
      db,
      input.id,
      nextActive,
      existing.currentQuantity,
      nextThreshold,
      now
    );
    newAlertId = synced.newAlertId;

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getIngredientById(db, input.id)!;

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'INGREDIENT_UPDATED',
    entityType: 'ingredient',
    entityId: input.id,
    details: {
      nameEn: updated.nameEn,
      minThreshold: updated.minThreshold,
      isActive: updated.isActive,
    },
  });

  if (newAlertId) {
    notifyLowStockAlert(db, io, newAlertId, updated);
  }
  io.to('role:OWNER').to('role:ADMIN').emit('inventory:updated', { ingredient: updated });
  return updated;
}

export function adjustIngredientStock(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    ingredientId: string;
    movementType: InventoryMovementType;
    quantity: number;
    reason: string;
    clientMutationId?: string;
    expectedVersion?: number;
    staffId: string;
    staffRole: StaffRole;
  }
): { ingredient: IngredientRecord; movement: InventoryMovementRecord; duplicate: boolean } {
  if (input.clientMutationId) {
    const existingMov = db
      .prepare(`
        SELECT m.*, i.name_en AS ingredient_name_en, i.name_ne AS ingredient_name_ne,
               i.unit, s.full_name AS actor_staff_name
        FROM inventory_movements m
        JOIN ingredients i ON i.id = m.ingredient_id
        LEFT JOIN staff s ON s.id = m.actor_staff_id
        WHERE m.client_mutation_id = ?
        LIMIT 1
      `)
      .get(input.clientMutationId) as Record<string, unknown> | undefined;

    if (existingMov) {
      if (existingMov.actor_staff_id && String(existingMov.actor_staff_id) !== input.staffId) {
        throw new InventoryDomainError(409, 'Mutation ID belongs to another staff member', {
          conflictType: 'DUPLICATE_CONFLICT',
          message: 'Duplicate inventory mutation ID used by a different staff account.',
          affectedEntityType: 'ingredient',
          affectedEntityId: String(existingMov.ingredient_id),
          localAttempt: { clientMutationId: input.clientMutationId },
          authoritativeState: null,
          resolutions: ['DISMISS'],
        });
      }
      return {
        ingredient: getIngredientById(db, String(existingMov.ingredient_id))!,
        movement: mapMovementRow(existingMov),
        duplicate: true,
      };
    }
  }

  if (
    (input.movementType === 'ADDITION' || input.movementType === 'REDUCTION') &&
    input.quantity <= 0
  ) {
    throw new InventoryDomainError(400, 'Quantity must be greater than 0 for stock addition or reduction');
  }

  const movementId = crypto.randomUUID();
  const now = new Date().toISOString();
  let newAlertId: string | null = null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const ingRow = db
      .prepare('SELECT * FROM ingredients WHERE id = ? LIMIT 1')
      .get(input.ingredientId) as Record<string, unknown> | undefined;

    if (!ingRow) {
      throw new InventoryDomainError(404, 'Ingredient not found');
    }

    const currentVersion = Number(ingRow.version ?? 1);
    if (input.expectedVersion !== undefined && currentVersion !== input.expectedVersion) {
      throw new InventoryDomainError(
        409,
        `Ingredient stock for "${String(ingRow.name_en)}" was updated concurrently on another device.`,
        {
          conflictType: 'INVENTORY_CONFLICT',
          message: `Expected version ${input.expectedVersion}, server is at version ${currentVersion} (qty: ${Number(ingRow.current_quantity ?? 0)} ${String(ingRow.unit)}).`,
          affectedEntityType: 'ingredient',
          affectedEntityId: input.ingredientId,
          localAttempt: {
            movementType: input.movementType,
            quantity: input.quantity,
            expectedVersion: input.expectedVersion,
          },
          authoritativeState: {
            version: currentVersion,
            currentQuantity: Number(ingRow.current_quantity ?? 0),
            unit: String(ingRow.unit),
          },
          resolutions: ['ACCEPT_SERVER', 'REVIEW_AND_RESUBMIT'],
        }
      );
    }

    const prevQty = roundQty(Number(ingRow.current_quantity ?? 0));
    const minThreshold = roundQty(Number(ingRow.min_threshold ?? 0));
    const isActive = Number(ingRow.is_active) === 1;
    const qty = roundQty(input.quantity);

    let newQty = prevQty;
    let deltaQty = 0;

    if (input.movementType === 'ADDITION') {
      deltaQty = qty;
      newQty = roundQty(prevQty + qty);
    } else if (input.movementType === 'REDUCTION') {
      deltaQty = roundQty(-qty);
      newQty = roundQty(prevQty - qty);
      if (newQty < 0) {
        throw new InventoryDomainError(
          400,
          `Cannot reduce stock by ${qty} ${String(ingRow.unit)}: only ${prevQty} available`
        );
      }
    } else {
      if (qty < 0) {
        throw new InventoryDomainError(400, 'Corrected stock quantity cannot be negative');
      }
      newQty = qty;
      deltaQty = roundQty(newQty - prevQty);
    }

    const upd = db
      .prepare(`
        UPDATE ingredients
        SET current_quantity = ?, updated_by_staff_id = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND version = ?
      `)
      .run(newQty, input.staffId, now, input.ingredientId, currentVersion);

    if (upd.changes === 0) {
      throw new InventoryDomainError(409, 'Ingredient stock was updated concurrently. Please refresh.');
    }

    db.prepare(`
      INSERT INTO inventory_movements (
        id, ingredient_id, movement_type, delta_quantity, previous_quantity,
        new_quantity, reason, actor_staff_id, client_mutation_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      movementId,
      input.ingredientId,
      input.movementType,
      deltaQty,
      prevQty,
      newQty,
      input.reason.trim(),
      input.staffId,
      input.clientMutationId ?? null,
      now
    );

    const synced = syncLowStockAlertInTx(db, input.ingredientId, isActive, newQty, minThreshold, now);
    newAlertId = synced.newAlertId;

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    if (
      err instanceof InventoryDomainError &&
      err.status === 409 &&
      err.conflict &&
      err.conflict.conflictType !== 'DUPLICATE_CONFLICT' &&
      input.clientMutationId
    ) {
      recordIdempotentMutation(db, {
        clientMutationId: input.clientMutationId,
        entityType: err.conflict.affectedEntityType,
        entityId: err.conflict.affectedEntityId,
        operation: 'INVENTORY_ADJUST',
        payload: {
          movementType: input.movementType,
          quantity: input.quantity,
          expectedVersion: input.expectedVersion,
        },
        status: 'CONFLICT',
        httpStatus: 409,
        responseBody: { error: err.message, conflict: err.conflict },
        actorKey: `staff:${input.staffId}`,
        conflictReason: err.conflict.conflictType,
      });
    }
    throw err;
  }

  const ingredient = getIngredientById(db, input.ingredientId)!;
  const movRow = db
    .prepare(`
      SELECT m.*, i.name_en AS ingredient_name_en, i.name_ne AS ingredient_name_ne,
             i.unit, s.full_name AS actor_staff_name
      FROM inventory_movements m
      JOIN ingredients i ON i.id = m.ingredient_id
      LEFT JOIN staff s ON s.id = m.actor_staff_id
      WHERE m.id = ?
      LIMIT 1
    `)
    .get(movementId) as Record<string, unknown>;
  const movement = mapMovementRow(movRow);

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: `INVENTORY_${input.movementType}`,
    entityType: 'ingredient',
    entityId: input.ingredientId,
    details: {
      nameEn: ingredient.nameEn,
      previousQuantity: movement.previousQuantity,
      deltaQuantity: movement.deltaQuantity,
      newQuantity: movement.newQuantity,
      reason: movement.reason,
    },
  });

  if (newAlertId) {
    notifyLowStockAlert(db, io, newAlertId, ingredient);
  }
  io.to('role:OWNER').to('role:ADMIN').emit('inventory:updated', { ingredient, movement });

  return { ingredient, movement, duplicate: false };
}
