import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import QRCode from 'qrcode';
import {
  CreateTableSchema,
  MergeTablesSchema,
  SeparateTablesSchema,
  UpdateTableSchema,
  type ResolvedTableQr,
  type RestaurantTable,
} from '@rms/shared';
import type { AppConfig } from '../config/env.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { hashToken, signQrTokenPayload } from '../security/pin.js';
import { recordAuditLog } from '../services/audit.service.js';
import { getUpcomingReservationsByTable } from '../services/reservation.service.js';
import { getRestaurantSettings } from './settings.routes.js';

const ACTIVE_ORDER_STATUSES = "('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED')";

function generateSecureQrToken(tableId: string, secret: string): { token: string; tokenHash: string } {
  const token = `tbl_${signQrTokenPayload(tableId, secret)}`;
  return { token, tokenHash: hashToken(token) };
}

function listTablesFromDb(db: DatabaseSync): RestaurantTable[] {
  const rows = db
    .prepare(`
      SELECT
        t.*,
        pt.table_number AS merged_into_table_number,
        q.qr_token,
        q.qr_version,
        q.rotated_at AS qr_rotated_at,
        (
          SELECT COUNT(*)
          FROM orders o
          WHERE o.table_id = t.id AND o.status IN ${ACTIVE_ORDER_STATUSES}
        ) AS active_order_count
      FROM restaurant_tables t
      LEFT JOIN restaurant_tables pt ON pt.id = t.merged_into_table_id
      LEFT JOIN table_qr_tokens q ON q.table_id = t.id
      ORDER BY length(t.table_number) ASC, t.table_number ASC
    `)
    .all() as Array<Record<string, unknown>>;

  const childrenMap = new Map<string, Array<{ id: string; tableNumber: string; label: string }>>();
  for (const r of rows) {
    const parentId = r.merged_into_table_id ? String(r.merged_into_table_id) : null;
    if (parentId) {
      const list = childrenMap.get(parentId) ?? [];
      list.push({
        id: String(r.id),
        tableNumber: String(r.table_number),
        label: String(r.label ?? ''),
      });
      childrenMap.set(parentId, list);
    }
  }

  const upcomingMap = getUpcomingReservationsByTable(db);

  return rows.map((r) => {
    const id = String(r.id);
    const activeOrderCount = Number(r.active_order_count ?? 0);
    const upcoming = upcomingMap.get(id) ?? null;
    const rawStatus = String(r.status) as RestaurantTable['status'];
    const effectiveStatus: RestaurantTable['status'] =
      rawStatus === 'AVAILABLE' && activeOrderCount === 0 && upcoming?.isImminentArrival
        ? 'RESERVED'
        : rawStatus;

    return {
      id,
      tableNumber: String(r.table_number),
      label: String(r.label ?? ''),
      capacity: Number(r.capacity),
      status: effectiveStatus,
      mergedIntoTableId: r.merged_into_table_id ? String(r.merged_into_table_id) : null,
      mergedIntoTableNumber: r.merged_into_table_number ? String(r.merged_into_table_number) : null,
      mergedChildren: childrenMap.get(id) ?? [],
      assignedWaiterId: r.assigned_waiter_id ? String(r.assigned_waiter_id) : null,
      isActive: Number(r.is_active) === 1,
      version: Number(r.version ?? 1),
      qrToken: String(r.qr_token ?? ''),
      qrVersion: Number(r.qr_version ?? 1),
      qrRotatedAt: String(r.qr_rotated_at ?? r.created_at),
      activeOrderCount,
      upcomingReservation: upcoming
        ? {
            id: upcoming.id,
            reservationNumber: upcoming.reservationNumber,
            customerName: upcoming.customerName,
            reservationDate: upcoming.reservationDate,
            reservationTime: upcoming.reservationTime,
            guestCount: upcoming.guestCount,
            checkedInAt: upcoming.checkedInAt,
          }
        : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  });
}

function getSingleTableFromDb(db: DatabaseSync, tableId: string): RestaurantTable | null {
  return listTablesFromDb(db).find((t) => t.id === tableId) ?? null;
}

export function createAdminTablesRouter(
  db: DatabaseSync,
  config: AppConfig,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.read'),
    (_req, res) => {
      res.json({ tables: listTablesFromDb(db) });
    }
  );

  router.post(
    '/',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CreateTableSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid table data', details: parsed.error.flatten() });
        return;
      }

      const { tableNumber, label, capacity } = parsed.data;
      const duplicate = db
        .prepare('SELECT id FROM restaurant_tables WHERE lower(table_number) = lower(?) LIMIT 1')
        .get(tableNumber) as { id: string } | undefined;

      if (duplicate) {
        res.status(409).json({ error: `Table number "${tableNumber}" already exists` });
        return;
      }

      const tableId = crypto.randomUUID();
      const qrId = crypto.randomUUID();
      const now = new Date().toISOString();
      const { token, tokenHash } = generateSecureQrToken(tableId, config.qrSecret);

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          INSERT INTO restaurant_tables (
            id, table_number, label, capacity, status, is_active, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'AVAILABLE', 1, 1, ?, ?)
        `).run(tableId, tableNumber, label, capacity, now, now);

        db.prepare(`
          INSERT INTO table_qr_tokens (
            id, table_id, qr_token, qr_token_hash, qr_version, created_at, rotated_at
          ) VALUES (?, ?, ?, ?, 1, ?, ?)
        `).run(qrId, tableId, token, tokenHash, now, now);

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'TABLE_CREATED',
        entityType: 'restaurant_table',
        entityId: tableId,
        details: { tableNumber, label, capacity },
        ipAddress: req.ip ?? null,
      });

      res.status(201).json({ table: getSingleTableFromDb(db, tableId) });
    }
  );

  router.patch(
    '/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateTableSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid table update', details: parsed.error.flatten() });
        return;
      }

      const tableId = String(req.params.id);
      const existing = getSingleTableFromDb(db, tableId);
      if (!existing) {
        res.status(404).json({ error: 'Table not found' });
        return;
      }

      const { tableNumber, label, capacity, status, isActive } = parsed.data;

      if (tableNumber && tableNumber.toLowerCase() !== existing.tableNumber.toLowerCase()) {
        const dup = db
          .prepare('SELECT id FROM restaurant_tables WHERE lower(table_number) = lower(?) AND id != ? LIMIT 1')
          .get(tableNumber, tableId) as { id: string } | undefined;
        if (dup) {
          res.status(409).json({ error: `Table number "${tableNumber}" already exists` });
          return;
        }
      }

      if (status && existing.status === 'MERGED') {
        res.status(400).json({ error: 'Cannot change status of a merged child table directly. Separate tables first.' });
        return;
      }

      if (isActive === false) {
        if (existing.mergedChildren.length > 0 || existing.status === 'MERGED') {
          res.status(400).json({ error: 'Separate merged tables before deactivating this table' });
          return;
        }
        if (existing.activeOrderCount > 0) {
          res.status(400).json({ error: 'Cannot deactivate a table with active orders' });
          return;
        }
      }

      const now = new Date().toISOString();
      const nextNumber = tableNumber ?? existing.tableNumber;
      const nextLabel = label ?? existing.label;
      const nextCapacity = capacity ?? existing.capacity;
      const nextStatus = status ?? existing.status;
      const nextIsActive = isActive !== undefined ? (isActive ? 1 : 0) : existing.isActive ? 1 : 0;

      db.prepare(`
        UPDATE restaurant_tables
        SET table_number = ?, label = ?, capacity = ?, status = ?, is_active = ?,
            version = version + 1, updated_at = ?
        WHERE id = ?
      `).run(nextNumber, nextLabel, nextCapacity, nextStatus, nextIsActive, now, tableId);

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action:
          isActive === false
            ? 'TABLE_DEACTIVATED'
            : isActive === true && !existing.isActive
              ? 'TABLE_REACTIVATED'
              : 'TABLE_UPDATED',
        entityType: 'restaurant_table',
        entityId: tableId,
        details: { tableNumber: nextNumber, status: nextStatus, isActive: nextIsActive === 1 },
        ipAddress: req.ip ?? null,
      });

      res.json({ table: getSingleTableFromDb(db, tableId) });
    }
  );

  router.post(
    '/merge',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = MergeTablesSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid merge payload', details: parsed.error.flatten() });
        return;
      }

      const { parentTableId } = parsed.data;
      const uniqueChildren = Array.from(new Set(parsed.data.childTableIds));

      if (uniqueChildren.includes(parentTableId)) {
        res.status(400).json({ error: 'A table cannot be merged into itself' });
        return;
      }

      const allTables = listTablesFromDb(db);
      const tableMap = new Map(allTables.map((t) => [t.id, t]));
      const parent = tableMap.get(parentTableId);

      if (!parent || !parent.isActive) {
        res.status(404).json({ error: 'Active parent table not found' });
        return;
      }
      if (parent.status === 'MERGED' || parent.mergedIntoTableId) {
        res.status(400).json({ error: 'Selected parent table is already merged into another table' });
        return;
      }

      const children: RestaurantTable[] = [];
      for (const childId of uniqueChildren) {
        const child = tableMap.get(childId);
        if (!child || !child.isActive) {
          res.status(404).json({ error: 'One or more selected child tables are missing or inactive' });
          return;
        }
        if (child.status === 'MERGED' || child.mergedIntoTableId) {
          res.status(400).json({ error: `Table ${child.tableNumber} is already merged` });
          return;
        }
        if (child.mergedChildren.length > 0) {
          res.status(400).json({
            error: `Table ${child.tableNumber} currently has other tables merged into it; separate it first`,
          });
          return;
        }
        children.push(child);
      }

      const now = new Date().toISOString();
      const anyOccupied =
        parent.status === 'OCCUPIED' ||
        children.some((c) => c.status === 'OCCUPIED' || c.activeOrderCount > 0);

      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const child of children) {
          db.prepare(`
            UPDATE restaurant_tables
            SET status = 'MERGED', merged_into_table_id = ?, version = version + 1, updated_at = ?
            WHERE id = ?
          `).run(parentTableId, now, child.id);

          db.prepare(`
            INSERT INTO table_merges (
              id, parent_table_id, child_table_id, merged_by_staff_id, merged_at
            ) VALUES (?, ?, ?, ?, ?)
          `).run(crypto.randomUUID(), parentTableId, child.id, req.session!.staff.id, now);
        }

        if (anyOccupied && parent.status !== 'OCCUPIED') {
          db.prepare(`
            UPDATE restaurant_tables
            SET status = 'OCCUPIED', version = version + 1, updated_at = ?
            WHERE id = ?
          `).run(now, parentTableId);
        }

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'TABLES_MERGED',
        entityType: 'restaurant_table',
        entityId: parentTableId,
        details: {
          parentTableNumber: parent.tableNumber,
          childTableIds: uniqueChildren,
          childTableNumbers: children.map((c) => c.tableNumber),
        },
        ipAddress: req.ip ?? null,
      });

      res.json({ tables: listTablesFromDb(db) });
    }
  );

  router.post(
    '/:parentTableId/separate',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = SeparateTablesSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid separation payload' });
        return;
      }

      const parentTableId = String(req.params.parentTableId);
      const allTables = listTablesFromDb(db);
      const parent = allTables.find((t) => t.id === parentTableId);

      if (!parent) {
        res.status(404).json({ error: 'Parent table not found' });
        return;
      }

      const currentChildren = allTables.filter((t) => t.mergedIntoTableId === parentTableId);
      if (currentChildren.length === 0) {
        res.status(400).json({ error: 'No merged tables found under this parent table' });
        return;
      }

      const requestedIds = parsed.data.childTableIds;
      const toSeparate = requestedIds
        ? currentChildren.filter((c) => requestedIds.includes(c.id))
        : currentChildren;

      if (toSeparate.length === 0) {
        res.status(400).json({ error: 'Specified tables are not merged into this parent table' });
        return;
      }

      const now = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const child of toSeparate) {
          const restoredStatus = child.activeOrderCount > 0 ? 'OCCUPIED' : 'AVAILABLE';
          db.prepare(`
            UPDATE restaurant_tables
            SET status = ?, merged_into_table_id = NULL, version = version + 1, updated_at = ?
            WHERE id = ?
          `).run(restoredStatus, now, child.id);

          db.prepare(`
            UPDATE table_merges
            SET unmerged_at = ?
            WHERE parent_table_id = ? AND child_table_id = ? AND unmerged_at IS NULL
          `).run(now, parentTableId, child.id);
        }
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'TABLES_SEPARATED',
        entityType: 'restaurant_table',
        entityId: parentTableId,
        details: {
          parentTableNumber: parent.tableNumber,
          separatedChildIds: toSeparate.map((c) => c.id),
          separatedTableNumbers: toSeparate.map((c) => c.tableNumber),
        },
        ipAddress: req.ip ?? null,
      });

      res.json({ tables: listTablesFromDb(db) });
    }
  );

  router.get(
    '/:id/qr',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.manage'),
    async (req: AuthenticatedRequest, res) => {
      const table = getSingleTableFromDb(db, String(req.params.id));
      if (!table) {
        res.status(404).json({ error: 'Table not found' });
        return;
      }

      const originHeader = typeof req.query.origin === 'string' && req.query.origin.startsWith('http')
        ? req.query.origin.replace(/\/+$/, '')
        : config.clientOrigin;
      const targetUrl = `${originHeader}/t/${table.qrToken}`;

      const [svg, pngDataUrl] = await Promise.all([
        QRCode.toString(targetUrl, {
          type: 'svg',
          margin: 2,
          width: 320,
          color: { dark: '#1C1917', light: '#FFFFFF' },
        }),
        QRCode.toDataURL(targetUrl, {
          margin: 2,
          width: 512,
          color: { dark: '#1C1917', light: '#FFFFFF' },
        }),
      ]);

      res.json({
        tableId: table.id,
        tableNumber: table.tableNumber,
        qrToken: table.qrToken,
        qrVersion: table.qrVersion,
        targetUrl,
        svg,
        pngDataUrl,
      });
    }
  );

  router.post(
    '/:id/qr/regenerate',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('tables.manage'),
    (req: AuthenticatedRequest, res) => {
      const tableId = String(req.params.id);
      const existing = getSingleTableFromDb(db, tableId);
      if (!existing) {
        res.status(404).json({ error: 'Table not found' });
        return;
      }

      const now = new Date().toISOString();
      const { token, tokenHash } = generateSecureQrToken(tableId, config.qrSecret);

      db.prepare(`
        UPDATE table_qr_tokens
        SET qr_token = ?, qr_token_hash = ?, qr_version = qr_version + 1, rotated_at = ?
        WHERE table_id = ?
      `).run(token, tokenHash, now, tableId);

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'TABLE_QR_REGENERATED',
        entityType: 'restaurant_table',
        entityId: tableId,
        details: { tableNumber: existing.tableNumber, newVersion: existing.qrVersion + 1 },
        ipAddress: req.ip ?? null,
      });

      res.json({ table: getSingleTableFromDb(db, tableId) });
    }
  );

  return router;
}

export function createPublicTablesRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/resolve/:qrToken', (req, res) => {
    const rawToken = String(req.params.qrToken ?? '').trim();
    if (!rawToken || rawToken.length < 16) {
      res.status(404).json({ error: 'Invalid or unknown table QR code' });
      return;
    }

    const tokenHash = hashToken(rawToken);
    const row = db
      .prepare(`
        SELECT
          t.id AS table_id,
          t.table_number,
          t.label,
          t.capacity,
          t.status,
          t.is_active,
          t.merged_into_table_id,
          pt.table_number AS merged_into_table_number,
          pt.is_active AS parent_is_active
        FROM table_qr_tokens q
        JOIN restaurant_tables t ON t.id = q.table_id
        LEFT JOIN restaurant_tables pt ON pt.id = t.merged_into_table_id
        WHERE q.qr_token_hash = ?
        LIMIT 1
      `)
      .get(tokenHash) as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Invalid or expired table QR code' });
      return;
    }

    if (Number(row.is_active) !== 1) {
      res.status(403).json({ error: 'This table is currently inactive. Please ask staff for assistance.' });
      return;
    }

    const settings = getRestaurantSettings(db);
    if (!settings) {
      res.status(500).json({ error: 'Restaurant settings not configured' });
      return;
    }

    const mergedIntoId = row.merged_into_table_id ? String(row.merged_into_table_id) : null;
    const mergedIntoNum = row.merged_into_table_number ? String(row.merged_into_table_number) : null;

    const payload: ResolvedTableQr = {
      tableId: String(row.table_id),
      tableNumber: String(row.table_number),
      label: String(row.label ?? ''),
      capacity: Number(row.capacity),
      status: String(row.status) as ResolvedTableQr['status'],
      effectiveTableId: mergedIntoId ?? String(row.table_id),
      effectiveTableNumber: mergedIntoNum ?? String(row.table_number),
      mergedIntoTableNumber: mergedIntoNum,
      restaurant: settings,
    };

    res.json(payload);
  });

  return router;
}
