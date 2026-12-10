import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  WaiterCheckoutRequestSchema,
  WaiterMergeRequestSchema,
  WaiterPlaceOrderSchema,
  WaiterTableAssignSchema,
  WaiterTableOccupancySchema,
  type WaiterOverviewMetrics,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  getCurrentMenuVersion,
  lookupIdempotentResponse,
  recordIdempotentMutation,
} from '../services/idempotency.service.js';
import { BillingDomainError, createBillForOrders } from '../services/billing.service.js';
import {
  createValidatedOrder,
  emitOrderUpdated,
  getStaffOrderById,
  listStaffOrders,
  OrderDomainError,
} from '../services/order.service.js';
import { listCategoriesFromDb, listMenuItemsFromDb } from './menu.routes.js';
import { getRestaurantSettings } from './settings.routes.js';
import { getUpcomingReservationsByTable } from '../services/reservation.service.js';

export function createWaiterRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/overview',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.read_all'),
    (_req, res) => {
      const tableCounts = db
        .prepare(`
          SELECT
            COUNT(*) AS active_tables,
            SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available_tables,
            SUM(CASE WHEN status = 'OCCUPIED' THEN 1 ELSE 0 END) AS occupied_tables
          FROM restaurant_tables
          WHERE is_active = 1
        `)
        .get() as {
          active_tables: number;
          available_tables: number | null;
          occupied_tables: number | null;
        };

      const orderCounts = db
        .prepare(`
          SELECT
            SUM(CASE WHEN status = 'READY' THEN 1 ELSE 0 END) AS ready_orders,
            SUM(CASE WHEN status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY') THEN 1 ELSE 0 END) AS active_orders,
            SUM(CASE WHEN status = 'SERVED' THEN 1 ELSE 0 END) AS served_orders
          FROM orders
        `)
        .get() as {
          ready_orders: number | null;
          active_orders: number | null;
          served_orders: number | null;
        };

      const metrics: WaiterOverviewMetrics = {
        activeTablesCount: Number(tableCounts.active_tables ?? 0),
        availableTablesCount: Number(tableCounts.available_tables ?? 0),
        occupiedTablesCount: Number(tableCounts.occupied_tables ?? 0),
        readyOrdersCount: Number(orderCounts.ready_orders ?? 0),
        activeOrdersCount: Number(orderCounts.active_orders ?? 0),
        recentlyServedCount: Number(orderCounts.served_orders ?? 0),
      };

      res.json(metrics);
    }
  );

  router.get(
    '/orders',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.read_all'),
    (_req, res) => {
      const orders = listStaffOrders(db, { orderBy: 'recent' });
      res.json({ orders });
    }
  );

  router.get(
    '/tables',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('tables.read'),
    (_req, res) => {
      const rows = db
        .prepare(`
          SELECT
            t.*,
            pt.table_number AS merged_into_table_number,
            w.full_name AS assigned_waiter_name,
            (
              SELECT COUNT(*)
              FROM orders o
              WHERE o.table_id = t.id AND o.status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED')
            ) AS active_order_count
          FROM restaurant_tables t
          LEFT JOIN restaurant_tables pt ON pt.id = t.merged_into_table_id
          LEFT JOIN staff w ON w.id = t.assigned_waiter_id
          WHERE t.is_active = 1
          ORDER BY length(t.table_number) ASC, t.table_number ASC
        `)
        .all() as Array<Record<string, unknown>>;

      const upcomingMap = getUpcomingReservationsByTable(db);

      const tables = rows.map((r) => {
        const id = String(r.id);
        const activeOrderCount = Number(r.active_order_count ?? 0);
        const upcoming = upcomingMap.get(id) ?? null;
        const rawStatus = String(r.status);
        const effectiveStatus =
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
          assignedWaiterId: r.assigned_waiter_id ? String(r.assigned_waiter_id) : null,
          assignedWaiterName: r.assigned_waiter_name ? String(r.assigned_waiter_name) : null,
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
        };
      });

      res.json({ tables });
    }
  );

  router.get(
    '/menu',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('menu.read'),
    (_req, res) => {
      const categories = listCategoriesFromDb(db, true);
      const items = listMenuItemsFromDb(db, { publicOnly: true });
      const settings = getRestaurantSettings(db);
      res.json({
        menuVersion: getCurrentMenuVersion(db),
        categories,
        items,
        billingConfig: {
          vatPercent: settings?.vatPercent ?? 13,
          serviceChargeEnabled: settings?.serviceChargeEnabled ?? false,
          serviceChargePercent: settings?.serviceChargePercent ?? 10,
        },
      });
    }
  );

  router.post(
    '/orders',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.create_for_customer'),
    (req: AuthenticatedRequest, res) => {
      const parsed = WaiterPlaceOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid order details', details: parsed.error.flatten() });
        return;
      }

      const actor = req.session!.staff;
      try {
        const result = createValidatedOrder(db, io, {
          tableId: parsed.data.tableId,
          placedByStaffId: actor.id,
          placedByStaffName: actor.fullName,
          clientMutationId: parsed.data.clientMutationId,
          expectedMenuVersion: parsed.data.expectedMenuVersion,
          expectedItems: parsed.data.expectedItems,
          customerName: parsed.data.customerName,
          customerPhone: parsed.data.customerPhone,
          items: parsed.data.items,
        });

        recordAuditLog(db, {
          actorStaffId: actor.id,
          actorRole: actor.role,
          action: 'WAITER_ORDER_CREATED',
          entityType: 'order',
          entityId: result.order.id,
          details: {
            orderNumber: result.order.orderNumber,
            tableNumber: result.order.tableNumber,
            totalAmount: result.order.totalAmount,
          },
          ipAddress: req.ip ?? null,
        });

        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        if (err instanceof OrderDomainError) {
          res.status(err.status).json({
            error: err.message,
            ...(err.conflict ? { conflict: err.conflict } : {}),
          });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/orders/:id/serve',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.serve'),
    (req: AuthenticatedRequest, res) => {
      const orderId = String(req.params.id);
      const actor = req.session!.staff;
      const clientMutationId =
        typeof req.body?.clientMutationId === 'string' && req.body.clientMutationId
          ? req.body.clientMutationId
          : undefined;
      const expectedVersion =
        req.body?.expectedVersion !== undefined ? Number(req.body.expectedVersion) : undefined;
      const actorKey = `staff:${actor.id}`;

      const idem = lookupIdempotentResponse(db, clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }

      const existing = getStaffOrderById(db, orderId);

      if (!existing) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      if (expectedVersion !== undefined && Number.isFinite(expectedVersion) && existing.version !== expectedVersion) {
        const conflict = {
          conflictType: 'VERSION_MISMATCH' as const,
          message: `Order ${existing.orderNumber} changed while offline (expected v${expectedVersion}, server v${existing.version} in ${existing.status}).`,
          affectedEntityType: 'order',
          affectedEntityId: orderId,
          localAttempt: { operation: 'WAITER_MARK_SERVED', expectedVersion },
          authoritativeState: { version: existing.version, status: existing.status },
          resolutions: ['ACCEPT_SERVER'] as Array<'ACCEPT_SERVER'>,
        };
        const responseBody = {
          error: 'Order was updated concurrently on another device',
          conflict,
        };
        if (clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId,
            entityType: 'order',
            entityId: orderId,
            operation: 'WAITER_MARK_SERVED',
            payload: { orderId, expectedVersion },
            status: 'CONFLICT',
            httpStatus: 409,
            responseBody,
            actorKey,
            conflictReason: conflict.conflictType,
            serverVersion: existing.version,
          });
        }
        res.status(409).json(responseBody);
        return;
      }

      if (existing.status === 'SERVED') {
        res.status(409).json({ error: 'Order has already been marked as served' });
        return;
      }

      if (existing.status !== 'READY') {
        res.status(400).json({
          error: `Only READY orders can be marked served (current status: ${existing.status})`,
        });
        return;
      }

      const now = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = db
          .prepare(`
            UPDATE orders
            SET status = 'SERVED',
                served_by_staff_id = ?,
                served_at = ?,
                version = version + 1,
                updated_at = ?
            WHERE id = ? AND version = ? AND status = 'READY'
          `)
          .run(actor.id, now, now, orderId, existing.version);

        if (result.changes === 0) {
          db.exec('ROLLBACK;');
          res.status(409).json({ error: 'Concurrent order update detected' });
          return;
        }

        db.prepare(`
          INSERT INTO order_activity_logs (
            id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
          ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_SERVED', ?, ?)
        `).run(
          crypto.randomUUID(),
          orderId,
          actor.id,
          actor.fullName,
          JSON.stringify({ servedBy: actor.fullName, tableNumber: existing.tableNumber }),
          now
        );

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: actor.id,
        actorRole: actor.role,
        action: 'WAITER_ORDER_SERVED',
        entityType: 'order',
        entityId: orderId,
        details: { orderNumber: existing.orderNumber, tableNumber: existing.tableNumber },
        ipAddress: req.ip ?? null,
      });

      const updated = getStaffOrderById(db, orderId)!;
      if (clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId,
          entityType: 'order',
          entityId: orderId,
          operation: 'WAITER_MARK_SERVED',
          payload: { orderId },
          status: 'APPLIED',
          httpStatus: 200,
          responseBody: { order: updated },
          actorKey,
          serverVersion: updated.version,
        });
      }
      emitOrderUpdated(io, updated, db);
      res.json({ order: updated });
    }
  );

  router.patch(
    '/tables/:id/occupancy',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('tables.assign_occupancy'),
    (req: AuthenticatedRequest, res) => {
      const parsed = WaiterTableOccupancySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid table status', details: parsed.error.flatten() });
        return;
      }

      const tableId = String(req.params.id);
      const actorKey = `staff:${req.session!.staff.id}`;
      const idem = lookupIdempotentResponse(db, parsed.data.clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }

      const table = db
        .prepare('SELECT id, table_number, status, is_active, version FROM restaurant_tables WHERE id = ? LIMIT 1')
        .get(tableId) as
        | { id: string; table_number: string; status: string; is_active: number; version: number }
        | undefined;

      if (!table || table.is_active !== 1) {
        res.status(404).json({ error: 'Active table not found' });
        return;
      }
      if (parsed.data.expectedVersion !== undefined && table.version !== parsed.data.expectedVersion) {
        const conflict = {
          conflictType: 'TABLE_CONFLICT' as const,
          message: `Table ${table.table_number} was updated (status: ${table.status}).`,
          affectedEntityType: 'restaurant_table',
          affectedEntityId: tableId,
          localAttempt: { operation: 'WAITER_TABLE_OCCUPANCY', status: parsed.data.status },
          authoritativeState: { status: table.status, version: table.version },
          resolutions: ['ACCEPT_SERVER'] as Array<'ACCEPT_SERVER'>,
        };
        const responseBody = {
          error: 'Table state changed on another device',
          conflict,
        };
        if (parsed.data.clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId: parsed.data.clientMutationId,
            entityType: 'restaurant_table',
            entityId: tableId,
            operation: 'WAITER_TABLE_OCCUPANCY',
            payload: parsed.data,
            status: 'CONFLICT',
            httpStatus: 409,
            responseBody,
            actorKey,
            conflictReason: conflict.conflictType,
            serverVersion: table.version,
          });
        }
        res.status(409).json(responseBody);
        return;
      }
      if (table.status === 'MERGED') {
        res.status(400).json({ error: 'Cannot change occupancy of a merged child table directly' });
        return;
      }

      const now = new Date().toISOString();
      db.prepare(`
        UPDATE restaurant_tables
        SET status = ?, version = version + 1, updated_at = ?
        WHERE id = ?
      `).run(parsed.data.status, now, tableId);

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'WAITER_TABLE_OCCUPANCY_UPDATED',
        entityType: 'restaurant_table',
        entityId: tableId,
        details: { tableNumber: table.table_number, previous: table.status, next: parsed.data.status },
        ipAddress: req.ip ?? null,
      });

      io.to('role:WAITER').to('role:OWNER').to('role:ADMIN').emit('tables:updated', { tableId });
      const body = { ok: true, status: parsed.data.status };
      if (parsed.data.clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId: parsed.data.clientMutationId,
          entityType: 'restaurant_table',
          entityId: tableId,
          operation: 'WAITER_TABLE_OCCUPANCY',
          payload: parsed.data,
          status: 'APPLIED',
          httpStatus: 200,
          responseBody: body,
          actorKey,
          serverVersion: table.version + 1,
        });
      }
      res.json(body);
    }
  );

  router.post(
    '/tables/:id/assign-waiter',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('tables.assign_occupancy'),
    (req: AuthenticatedRequest, res) => {
      const parsed = WaiterTableAssignSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid waiter assignment payload' });
        return;
      }

      const tableId = String(req.params.id);
      const actorKey = `staff:${req.session!.staff.id}`;
      const idem = lookupIdempotentResponse(db, parsed.data.clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }

      const table = db
        .prepare('SELECT id, table_number, is_active, version FROM restaurant_tables WHERE id = ? LIMIT 1')
        .get(tableId) as { id: string; table_number: string; is_active: number; version: number } | undefined;

      if (!table || table.is_active !== 1) {
        res.status(404).json({ error: 'Active table not found' });
        return;
      }

      const targetWaiterId =
        parsed.data.waiterId === undefined ? req.session!.staff.id : parsed.data.waiterId;

      if (targetWaiterId) {
        const staffRow = db
          .prepare('SELECT id, full_name FROM staff WHERE id = ? AND is_active = 1 LIMIT 1')
          .get(targetWaiterId) as { id: string; full_name: string } | undefined;
        if (!staffRow) {
          res.status(404).json({ error: 'Target staff member not found or disabled' });
          return;
        }
      }

      const now = new Date().toISOString();
      db.prepare(`
        UPDATE restaurant_tables
        SET assigned_waiter_id = ?, version = version + 1, updated_at = ?
        WHERE id = ?
      `).run(targetWaiterId, now, tableId);

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'WAITER_TABLE_ASSIGNED',
        entityType: 'restaurant_table',
        entityId: tableId,
        details: { tableNumber: table.table_number, assignedWaiterId: targetWaiterId },
        ipAddress: req.ip ?? null,
      });

      io.to('role:WAITER').to('role:OWNER').to('role:ADMIN').emit('tables:updated', { tableId });
      const body = { ok: true, assignedWaiterId: targetWaiterId };
      if (parsed.data.clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId: parsed.data.clientMutationId,
          entityType: 'restaurant_table',
          entityId: tableId,
          operation: 'WAITER_TABLE_ASSIGN',
          payload: { targetWaiterId },
          status: 'APPLIED',
          httpStatus: 200,
          responseBody: body,
          actorKey,
          serverVersion: table.version + 1,
        });
      }
      res.json(body);
    }
  );

  router.post(
    '/tables/merge-request',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('tables.assign_occupancy'),
    (req: AuthenticatedRequest, res) => {
      const parsed = WaiterMergeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid merge request', details: parsed.error.flatten() });
        return;
      }

      const actor = req.session!.staff;
      const actorKey = `staff:${actor.id}`;
      const idem = lookupIdempotentResponse(db, parsed.data.clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }
      const now = new Date().toISOString();
      const notificationId = crypto.randomUUID();

      db.prepare(`
        INSERT INTO notifications (
          id, target_role, type, title_en, title_ne, message_en, message_ne, payload_json, created_at
        ) VALUES (?, 'ADMIN', 'TABLE_MERGE_REQUEST', ?, ?, ?, ?, ?, ?)
      `).run(
        notificationId,
        `Table ${parsed.data.requestType} Request`,
        `टेबल ${parsed.data.requestType} अनुरोध`,
        `${actor.fullName} requested table ${parsed.data.requestType.toLowerCase()}`,
        `${actor.fullName} ले टेबल ${parsed.data.requestType} अनुरोध गर्नुभयो`,
        JSON.stringify(parsed.data),
        now
      );

      recordAuditLog(db, {
        actorStaffId: actor.id,
        actorRole: actor.role,
        action: `WAITER_TABLE_${parsed.data.requestType}_REQUESTED`,
        entityType: 'restaurant_table',
        entityId: parsed.data.parentTableId,
        details: parsed.data,
        ipAddress: req.ip ?? null,
      });

      io.to('role:OWNER').to('role:ADMIN').emit('table:merge-request', {
        id: notificationId,
        requestedBy: actor.fullName,
        ...parsed.data,
        createdAt: now,
      });

      const body = { ok: true, requestId: notificationId };
      if (parsed.data.clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId: parsed.data.clientMutationId,
          entityType: 'restaurant_table',
          entityId: parsed.data.parentTableId,
          operation: 'WAITER_MERGE_REQUEST',
          payload: parsed.data,
          status: 'APPLIED',
          httpStatus: 201,
          responseBody: body,
          actorKey,
        });
      }
      res.status(201).json(body);
    }
  );

  router.post(
    '/checkout-request',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('billing.checkout_request'),
    (req: AuthenticatedRequest, res) => {
      const parsed = WaiterCheckoutRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid checkout request', details: parsed.error.flatten() });
        return;
      }

      const actor = req.session!.staff;
      try {
        const result = createBillForOrders(db, io, {
          billType: parsed.data.billType,
          tableId: parsed.data.tableId,
          orderIds: parsed.data.orderIds,
          createdByStaffId: actor.id,
          actorRole: actor.role,
        });

        const now = new Date().toISOString();
        const notificationId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO notifications (
            id, target_role, type, title_en, title_ne, message_en, message_ne, payload_json, created_at
          ) VALUES (?, 'ADMIN', 'CHECKOUT_REQUEST', ?, ?, ?, ?, ?, ?)
        `).run(
          notificationId,
          `Checkout Requested (${result.bill.billNumber})`,
          `चेकआउट अनुरोध (${result.bill.billNumber})`,
          `${actor.fullName} requested ${parsed.data.billType.toLowerCase()} checkout for Table ${result.bill.tableNumber}`,
          `${actor.fullName} ले टेबल ${result.bill.tableNumber} को लागि बिल अनुरोध गर्नुभयो`,
          JSON.stringify({
            billId: result.bill.id,
            billNumber: result.bill.billNumber,
            tableNumber: result.bill.tableNumber,
            totalAmount: result.bill.totalAmount,
            note: parsed.data.note,
          }),
          now
        );

        recordAuditLog(db, {
          actorStaffId: actor.id,
          actorRole: actor.role,
          action: 'WAITER_CHECKOUT_REQUESTED',
          entityType: 'bill',
          entityId: result.bill.id,
          details: {
            billNumber: result.bill.billNumber,
            billType: result.bill.billType,
            orderIds: parsed.data.orderIds,
          },
          ipAddress: req.ip ?? null,
        });

        io.to('role:OWNER').to('role:ADMIN').emit('checkout:requested', {
          bill: result.bill,
          requestedBy: actor.fullName,
          note: parsed.data.note,
        });

        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        if (err instanceof BillingDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  return router;
}
