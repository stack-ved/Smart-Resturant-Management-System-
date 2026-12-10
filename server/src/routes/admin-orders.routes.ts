import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  AssignChefSchema,
  OrderStatusSchema,
  type ChefWorkloadSummary,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import { getBusinessDayUtcRange, getCurrentBusinessDate } from '../utils/businessTime.js';
import {
  emitOrderUpdated,
  getOrderActivityHistory,
  getStaffOrderById,
  listStaffOrders,
} from '../services/order.service.js';

export function createAdminOrdersRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/orders',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('orders.read_all'),
    (req, res) => {
      const statusParsed = req.query.status
        ? OrderStatusSchema.safeParse(req.query.status)
        : null;

      const orders = listStaffOrders(db, {
        status: statusParsed?.success ? statusParsed.data : undefined,
        tableId: typeof req.query.tableId === 'string' && req.query.tableId ? req.query.tableId : undefined,
        assignedChefId:
          typeof req.query.assignedChefId === 'string' && req.query.assignedChefId
            ? req.query.assignedChefId
            : undefined,
        date: typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        orderBy: 'recent',
      });

      res.json({ orders });
    }
  );

  router.get(
    '/orders/:id/activity',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('orders.read_all'),
    (req, res) => {
      const orderId = String(req.params.id);
      const order = getStaffOrderById(db, orderId);
      if (!order) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      const activity = getOrderActivityHistory(db, orderId);
      const assignments = db
        .prepare(`
          SELECT ca.*, c.full_name AS chef_name, ab.full_name AS assigned_by_name
          FROM chef_assignments ca
          JOIN staff c ON c.id = ca.chef_staff_id
          LEFT JOIN staff ab ON ab.id = ca.assigned_by_staff_id
          WHERE ca.order_id = ?
          ORDER BY ca.assigned_at ASC
        `)
        .all(orderId);

      res.json({ order, activity, assignments });
    }
  );

  router.post(
    '/orders/:id/assign',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('orders.kitchen_workflow'),
    (req: AuthenticatedRequest, res) => {
      const parsed = AssignChefSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid chefId is required' });
        return;
      }

      const orderId = String(req.params.id);
      const existing = getStaffOrderById(db, orderId);
      if (!existing) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      if (existing.status === 'REJECTED' || existing.status === 'CANCELLED' || existing.status === 'COMPLETED') {
        res.status(400).json({ error: `Cannot reassign a ${existing.status.toLowerCase()} order` });
        return;
      }

      const chefRow = db
        .prepare("SELECT id, full_name FROM staff WHERE id = ? AND role = 'CHEF' AND is_active = 1 LIMIT 1")
        .get(parsed.data.chefId) as { id: string; full_name: string } | undefined;

      if (!chefRow) {
        res.status(404).json({ error: 'Active chef not found' });
        return;
      }

      const actor = req.session!.staff;
      const now = new Date().toISOString();

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          UPDATE chef_assignments
          SET unassigned_at = ?
          WHERE order_id = ? AND unassigned_at IS NULL
        `).run(now, orderId);

        db.prepare(`
          UPDATE orders
          SET assigned_chef_id = ?, version = version + 1, updated_at = ?
          WHERE id = ?
        `).run(chefRow.id, now, orderId);

        db.prepare(`
          INSERT INTO chef_assignments (id, order_id, chef_staff_id, assigned_by_staff_id, assigned_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(crypto.randomUUID(), orderId, chefRow.id, actor.id, now);

        db.prepare(`
          INSERT INTO order_activity_logs (
            id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
          ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_CHEF_ASSIGNED', ?, ?)
        `).run(
          crypto.randomUUID(),
          orderId,
          actor.id,
          actor.fullName,
          JSON.stringify({
            previousChefId: existing.assignedChefId,
            previousChefName: existing.assignedChefName,
            newChefId: chefRow.id,
            newChefName: chefRow.full_name,
          }),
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
        action: 'ADMIN_ORDER_CHEF_ASSIGNED',
        entityType: 'order',
        entityId: orderId,
        details: {
          orderNumber: existing.orderNumber,
          previousChefName: existing.assignedChefName,
          newChefName: chefRow.full_name,
        },
        ipAddress: req.ip ?? null,
      });

      const updated = getStaffOrderById(db, orderId)!;
      emitOrderUpdated(io, updated);
      res.json({ order: updated });
    }
  );

  router.get(
    '/kitchen/workload',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('orders.read_all'),
    (_req, res) => {
      const { startUtcIso, endUtcIso } = getBusinessDayUtcRange(getCurrentBusinessDate());
      const rows = db
        .prepare(`
          SELECT
            s.id AS chef_id,
            s.full_name AS chef_name,
            SUM(CASE WHEN o.status = 'ACCEPTED' THEN 1 ELSE 0 END) AS accepted_count,
            SUM(CASE WHEN o.status = 'PREPARING' THEN 1 ELSE 0 END) AS preparing_count,
            SUM(CASE WHEN o.status = 'READY' THEN 1 ELSE 0 END) AS ready_count,
            SUM(CASE WHEN o.status IN ('SERVED', 'COMPLETED') AND o.created_at >= ? AND o.created_at < ? THEN 1 ELSE 0 END) AS completed_today_count
          FROM staff s
          LEFT JOIN orders o ON o.assigned_chef_id = s.id
          WHERE s.role = 'CHEF' AND s.is_active = 1
          GROUP BY s.id, s.full_name
          ORDER BY s.full_name ASC
        `)
        .all(startUtcIso, endUtcIso) as Array<Record<string, unknown>>;

      const workload: ChefWorkloadSummary[] = rows.map((r) => ({
        chefId: String(r.chef_id),
        chefName: String(r.chef_name),
        acceptedCount: Number(r.accepted_count ?? 0),
        preparingCount: Number(r.preparing_count ?? 0),
        readyCount: Number(r.ready_count ?? 0),
        completedTodayCount: Number(r.completed_today_count ?? 0),
      }));

      res.json({ workload });
    }
  );

  return router;
}
