import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  canChefModifyOrder,
  isValidKitchenTransition,
  KitchenPrioritySchema,
  KitchenTransitionSchema,
  RejectOrderSchema,
  type SessionInfo,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  lookupIdempotentResponse,
  recordIdempotentMutation,
} from '../services/idempotency.service.js';
import {
  emitOrderUpdated,
  getStaffOrderById,
  listStaffOrders,
} from '../services/order.service.js';

function resolveActingChef(session: SessionInfo): { id: string; name: string } | null {
  if (session.activeChef) {
    return { id: session.activeChef.id, name: session.activeChef.fullName };
  }
  if (session.staff.role === 'CHEF') {
    return { id: session.staff.id, name: session.staff.fullName };
  }
  return null;
}

export function createKitchenRouter(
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
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.read_all'),
    (_req, res) => {
      const orders = listStaffOrders(db, { orderBy: 'kitchen' });
      res.json({ orders });
    }
  );

  router.post(
    '/orders/:id/claim',
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.kitchen_workflow'),
    (req: AuthenticatedRequest, res) => {
      const orderId = String(req.params.id);
      const session = req.session!;
      const clientMutationId =
        typeof req.body?.clientMutationId === 'string' && req.body.clientMutationId
          ? req.body.clientMutationId
          : undefined;
      const expectedVersion =
        req.body?.expectedVersion !== undefined ? Number(req.body.expectedVersion) : undefined;
      const actorKey = `staff:${session.staff.id}`;

      const idem = lookupIdempotentResponse(db, clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }

      const actingChef = resolveActingChef(session);

      if (!actingChef) {
        res.status(400).json({ error: 'Please select an active chef before claiming an order' });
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
          message: `Expected order version ${expectedVersion}, but server is at version ${existing.version} (${existing.status}).`,
          affectedEntityType: 'order',
          affectedEntityId: orderId,
          localAttempt: { operation: 'KITCHEN_CLAIM', expectedVersion },
          authoritativeState: { version: existing.version, status: existing.status, assignedChefName: existing.assignedChefName },
          resolutions: ['ACCEPT_SERVER', 'DISMISS'] as Array<'ACCEPT_SERVER' | 'DISMISS'>,
        };
        const responseBody = {
          error: 'Order was updated on another device. Please review latest order state.',
          conflict,
        };
        if (clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId,
            entityType: 'order',
            entityId: orderId,
            operation: 'KITCHEN_CLAIM',
            payload: { expectedVersion },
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

      if (existing.status === 'REJECTED' || existing.status === 'CANCELLED' || existing.status === 'COMPLETED') {
        res.status(400).json({ error: `Cannot claim a ${existing.status.toLowerCase()} order` });
        return;
      }

      if (existing.assignedChefId && existing.assignedChefId !== actingChef.id) {
        const conflict = {
          conflictType: 'INVALID_STATUS_TRANSITION' as const,
          message: `Order ${existing.orderNumber} is already claimed by ${existing.assignedChefName ?? 'another chef'}.`,
          affectedEntityType: 'order',
          affectedEntityId: orderId,
          localAttempt: { operation: 'KITCHEN_CLAIM', chefId: actingChef.id },
          authoritativeState: { version: existing.version, status: existing.status, assignedChefName: existing.assignedChefName },
          resolutions: ['ACCEPT_SERVER'] as Array<'ACCEPT_SERVER'>,
        };
        const responseBody = {
          error: `Order is already assigned to ${existing.assignedChefName ?? 'another chef'}`,
          conflict,
        };
        if (clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId,
            entityType: 'order',
            entityId: orderId,
            operation: 'KITCHEN_CLAIM',
            payload: { chefId: actingChef.id },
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

      if (existing.assignedChefId === actingChef.id) {
        res.json({ order: existing });
        return;
      }

      const now = new Date().toISOString();
      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = db
          .prepare(`
            UPDATE orders
            SET assigned_chef_id = ?, version = version + 1, updated_at = ?
            WHERE id = ? AND version = ? AND assigned_chef_id IS NULL
          `)
          .run(actingChef.id, now, orderId, existing.version);

        if (result.changes === 0) {
          db.exec('ROLLBACK;');
          res.status(409).json({ error: 'Order was updated concurrently. Please refresh.' });
          return;
        }

        db.prepare(`
          INSERT INTO chef_assignments (id, order_id, chef_staff_id, assigned_by_staff_id, assigned_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(crypto.randomUUID(), orderId, actingChef.id, session.staff.id, now);

        db.prepare(`
          INSERT INTO order_activity_logs (
            id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
          ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_CLAIMED_BY_CHEF', ?, ?)
        `).run(
          crypto.randomUUID(),
          orderId,
          actingChef.id,
          actingChef.name,
          JSON.stringify({ chefId: actingChef.id, chefName: actingChef.name }),
          now
        );

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: actingChef.id,
        actorRole: session.staff.role,
        action: 'KITCHEN_ORDER_CLAIMED',
        entityType: 'order',
        entityId: orderId,
        details: { orderNumber: existing.orderNumber, chefName: actingChef.name },
        ipAddress: req.ip ?? null,
      });

      const updated = getStaffOrderById(db, orderId)!;
      if (clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId,
          entityType: 'order',
          entityId: orderId,
          operation: 'KITCHEN_CLAIM',
          payload: { chefId: actingChef.id },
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

  router.post(
    '/orders/:id/transition',
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.kitchen_workflow'),
    (req: AuthenticatedRequest, res) => {
      const parsed = KitchenTransitionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status transition request', details: parsed.error.flatten() });
        return;
      }

      const orderId = String(req.params.id);
      const session = req.session!;
      const actingChef = resolveActingChef(session);
      const { nextStatus, expectedVersion, clientMutationId } = parsed.data;
      const actorKey = `staff:${session.staff.id}`;

      const idem = lookupIdempotentResponse(db, clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }

      if (session.staff.role === 'CHEF' && !actingChef) {
        res.status(400).json({ error: 'Active chef must be identified before modifying orders' });
        return;
      }

      const existing = getStaffOrderById(db, orderId);
      if (!existing) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      if (!canChefModifyOrder(session.staff.role, actingChef?.id ?? null, existing.assignedChefId)) {
        res.status(403).json({
          error: `Only assigned chef (${existing.assignedChefName ?? 'assigned chef'}) can modify this order`,
        });
        return;
      }

      if (expectedVersion !== undefined && existing.version !== expectedVersion) {
        const conflict = {
          conflictType: 'VERSION_MISMATCH' as const,
          message: `Order ${existing.orderNumber} changed while offline (expected v${expectedVersion}, server v${existing.version} in ${existing.status}).`,
          affectedEntityType: 'order',
          affectedEntityId: orderId,
          localAttempt: { operation: 'KITCHEN_TRANSITION', nextStatus, expectedVersion },
          authoritativeState: { version: existing.version, status: existing.status, orderNumber: existing.orderNumber },
          resolutions: ['ACCEPT_SERVER', 'DISMISS'] as Array<'ACCEPT_SERVER' | 'DISMISS'>,
        };
        const responseBody = {
          error: 'Order was modified by another action. Please retry with the latest state.',
          conflict,
        };
        if (clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId,
            entityType: 'order',
            entityId: orderId,
            operation: 'KITCHEN_TRANSITION',
            payload: { nextStatus, expectedVersion },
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

      if (existing.status === nextStatus) {
        const conflict = {
          conflictType: 'INVALID_STATUS_TRANSITION' as const,
          message: `Order ${existing.orderNumber} is already at ${nextStatus}.`,
          affectedEntityType: 'order',
          affectedEntityId: orderId,
          localAttempt: { operation: 'KITCHEN_TRANSITION', nextStatus },
          authoritativeState: { version: existing.version, status: existing.status },
          resolutions: ['ACCEPT_SERVER'] as Array<'ACCEPT_SERVER'>,
        };
        const responseBody = {
          error: `Order is already in ${nextStatus} stage`,
          conflict,
        };
        if (clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId,
            entityType: 'order',
            entityId: orderId,
            operation: 'KITCHEN_TRANSITION',
            payload: { nextStatus, expectedVersion },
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

      if (!isValidKitchenTransition(existing.status, nextStatus)) {
        res.status(400).json({
          error: `Invalid transition from ${existing.status} to ${nextStatus}`,
        });
        return;
      }

      const now = new Date().toISOString();
      const autoAssignChef =
        !existing.assignedChefId && actingChef ? actingChef.id : existing.assignedChefId;

      const acceptedAt = nextStatus === 'ACCEPTED' ? now : existing.acceptedAt;
      const preparingAt = nextStatus === 'PREPARING' ? now : existing.preparingAt;
      const readyAt = nextStatus === 'READY' ? now : existing.readyAt;
      const completedAt = nextStatus === 'COMPLETED' ? now : existing.completedAt;

      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = db
          .prepare(`
            UPDATE orders
            SET status = ?,
                assigned_chef_id = ?,
                accepted_at = ?,
                preparing_at = ?,
                ready_at = ?,
                completed_at = ?,
                version = version + 1,
                updated_at = ?
            WHERE id = ? AND version = ?
          `)
          .run(
            nextStatus,
            autoAssignChef,
            acceptedAt,
            preparingAt,
            readyAt,
            completedAt,
            now,
            orderId,
            existing.version
          );

        if (result.changes === 0) {
          db.exec('ROLLBACK;');
          res.status(409).json({ error: 'Concurrent order modification detected' });
          return;
        }

        if (!existing.assignedChefId && autoAssignChef) {
          db.prepare(`
            INSERT INTO chef_assignments (id, order_id, chef_staff_id, assigned_by_staff_id, assigned_at)
            VALUES (?, ?, ?, ?, ?)
          `).run(crypto.randomUUID(), orderId, autoAssignChef, session.staff.id, now);
        }

        const actorId = actingChef?.id ?? session.staff.id;
        const actorName = actingChef?.name ?? session.staff.fullName;

        db.prepare(`
          INSERT INTO order_activity_logs (
            id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
          ) VALUES (?, ?, 'STAFF', ?, ?, ?, ?, ?)
        `).run(
          crypto.randomUUID(),
          orderId,
          actorId,
          actorName,
          `ORDER_STATUS_${nextStatus}`,
          JSON.stringify({ from: existing.status, to: nextStatus }),
          now
        );

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: actingChef?.id ?? session.staff.id,
        actorRole: session.staff.role,
        action: `KITCHEN_ORDER_${nextStatus}`,
        entityType: 'order',
        entityId: orderId,
        details: { orderNumber: existing.orderNumber, from: existing.status, to: nextStatus },
        ipAddress: req.ip ?? null,
      });

      const updated = getStaffOrderById(db, orderId)!;
      if (clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId,
          entityType: 'order',
          entityId: orderId,
          operation: 'KITCHEN_TRANSITION',
          payload: { nextStatus, expectedVersion },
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

  router.post(
    '/orders/:id/reject',
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.kitchen_workflow'),
    (req: AuthenticatedRequest, res) => {
      const parsed = RejectOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Rejection reason is required (at least 3 characters)',
          details: parsed.error.flatten(),
        });
        return;
      }

      const orderId = String(req.params.id);
      const session = req.session!;
      const actorKey = `staff:${session.staff.id}`;
      const idem = lookupIdempotentResponse(db, parsed.data.clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }
      const actingChef = resolveActingChef(session);
      const existing = getStaffOrderById(db, orderId);

      if (!existing) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      if (!canChefModifyOrder(session.staff.role, actingChef?.id ?? null, existing.assignedChefId)) {
        res.status(403).json({
          error: `Only assigned chef (${existing.assignedChefName ?? 'assigned chef'}) can reject this order`,
        });
        return;
      }

      if (parsed.data.expectedVersion !== undefined && existing.version !== parsed.data.expectedVersion) {
        res.status(409).json({
          error: 'Concurrent order modification detected',
          conflict: {
            conflictType: 'VERSION_MISMATCH',
            message: `Order ${existing.orderNumber} changed while offline (expected v${parsed.data.expectedVersion}, server v${existing.version} in ${existing.status}).`,
            affectedEntityType: 'order',
            affectedEntityId: orderId,
            localAttempt: { operation: 'KITCHEN_REJECT', reason: parsed.data.reason, expectedVersion: parsed.data.expectedVersion },
            authoritativeState: { version: existing.version, status: existing.status },
            resolutions: ['ACCEPT_SERVER'],
          },
        });
        return;
      }

      if (!isValidKitchenTransition(existing.status, 'REJECTED')) {
        res.status(400).json({ error: `Cannot reject an order in ${existing.status} stage` });
        return;
      }

      const now = new Date().toISOString();
      const actorId = actingChef?.id ?? session.staff.id;
      const actorName = actingChef?.name ?? session.staff.fullName;

      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = db
          .prepare(`
            UPDATE orders
            SET status = 'REJECTED',
                rejection_reason = ?,
                rejected_by_staff_id = ?,
                rejected_at = ?,
                assigned_chef_id = COALESCE(assigned_chef_id, ?),
                version = version + 1,
                updated_at = ?
            WHERE id = ? AND version = ?
          `)
          .run(
            parsed.data.reason,
            actorId,
            now,
            actingChef?.id ?? null,
            now,
            orderId,
            existing.version
          );

        if (result.changes === 0) {
          db.exec('ROLLBACK;');
          res.status(409).json({ error: 'Concurrent order modification detected' });
          return;
        }

        db.prepare(`
          INSERT INTO order_activity_logs (
            id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
          ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_REJECTED', ?, ?)
        `).run(
          crypto.randomUUID(),
          orderId,
          actorId,
          actorName,
          JSON.stringify({ from: existing.status, reason: parsed.data.reason }),
          now
        );

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      recordAuditLog(db, {
        actorStaffId: actorId,
        actorRole: session.staff.role,
        action: 'KITCHEN_ORDER_REJECTED',
        entityType: 'order',
        entityId: orderId,
        details: { orderNumber: existing.orderNumber, reason: parsed.data.reason },
        ipAddress: req.ip ?? null,
      });

      const updated = getStaffOrderById(db, orderId)!;
      if (parsed.data.clientMutationId) {
        recordIdempotentMutation(db, {
          clientMutationId: parsed.data.clientMutationId,
          entityType: 'order',
          entityId: orderId,
          operation: 'KITCHEN_REJECT',
          payload: { reason: parsed.data.reason },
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
    '/orders/:id/priority',
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    auth.requirePermission('orders.kitchen_workflow'),
    (req: AuthenticatedRequest, res) => {
      const parsed = KitchenPrioritySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid priority value', details: parsed.error.flatten() });
        return;
      }

      const orderId = String(req.params.id);
      const session = req.session!;
      const actorKey = `staff:${session.staff.id}`;
      const idem = lookupIdempotentResponse(db, parsed.data.clientMutationId, actorKey);
      if (idem.hit && idem.result) {
        res.status(idem.result.httpStatus === 201 ? 200 : idem.result.httpStatus).json(idem.result.body);
        return;
      }
      const actingChef = resolveActingChef(session);

      if (session.staff.role === 'CHEF' && !actingChef) {
        res.status(400).json({ error: 'Active chef must be identified before prioritizing orders' });
        return;
      }

      const now = new Date().toISOString();
      const actorId = actingChef?.id ?? session.staff.id;
      const actorName = actingChef?.name ?? session.staff.fullName;
      let updated: ReturnType<typeof getStaffOrderById> = null;

      db.exec('BEGIN IMMEDIATE;');
      try {
        const existing = getStaffOrderById(db, orderId);

        if (!existing) {
          db.exec('ROLLBACK;');
          res.status(404).json({ error: 'Order not found' });
          return;
        }

        if (!canChefModifyOrder(session.staff.role, actingChef?.id ?? null, existing.assignedChefId)) {
          db.exec('ROLLBACK;');
          res.status(403).json({
            error: `Only assigned chef (${existing.assignedChefName ?? 'assigned chef'}) can prioritize this order`,
          });
          return;
        }

        if (
          parsed.data.expectedVersion !== undefined &&
          existing.version !== parsed.data.expectedVersion
        ) {
          const conflict = {
            conflictType: 'VERSION_MISMATCH' as const,
            message: `Order ${existing.orderNumber} changed while offline (expected v${parsed.data.expectedVersion}, server v${existing.version} in ${existing.status}).`,
            affectedEntityType: 'order',
            affectedEntityId: orderId,
            localAttempt: {
              operation: 'KITCHEN_PRIORITY',
              priorityRank: parsed.data.priorityRank,
              expectedVersion: parsed.data.expectedVersion,
            },
            authoritativeState: {
              version: existing.version,
              status: existing.status,
              priorityRank: existing.priorityRank,
              orderNumber: existing.orderNumber,
            },
            resolutions: ['ACCEPT_SERVER', 'DISMISS'] as Array<'ACCEPT_SERVER' | 'DISMISS'>,
          };
          const responseBody = {
            error: 'Order was modified by another action. Please retry with the latest state.',
            conflict,
          };

          if (parsed.data.clientMutationId) {
            recordIdempotentMutation(db, {
              clientMutationId: parsed.data.clientMutationId,
              entityType: 'order',
              entityId: orderId,
              operation: 'KITCHEN_PRIORITY',
              payload: {
                priorityRank: parsed.data.priorityRank,
                expectedVersion: parsed.data.expectedVersion,
              },
              status: 'CONFLICT',
              httpStatus: 409,
              responseBody,
              actorKey,
              conflictReason: conflict.conflictType,
              serverVersion: existing.version,
            });
            db.exec('COMMIT;');
          } else {
            db.exec('ROLLBACK;');
          }

          res.status(409).json(responseBody);
          return;
        }

        const updateResult = db
          .prepare(`
            UPDATE orders SET priority_rank = ?, version = version + 1, updated_at = ?
            WHERE id = ? AND version = ?
          `)
          .run(parsed.data.priorityRank, now, orderId, existing.version);

        if (updateResult.changes === 0) {
          db.exec('ROLLBACK;');
          res.status(409).json({
            error: 'Order was modified by another action. Please retry with the latest state.',
          });
          return;
        }

        db.prepare(`
          INSERT INTO order_activity_logs (
            id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
          ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_PRIORITY_CHANGED', ?, ?)
        `).run(
          crypto.randomUUID(),
          orderId,
          actorId,
          actorName,
          JSON.stringify({ previous: existing.priorityRank, next: parsed.data.priorityRank }),
          now
        );

        updated = getStaffOrderById(db, orderId)!;
        if (parsed.data.clientMutationId) {
          recordIdempotentMutation(db, {
            clientMutationId: parsed.data.clientMutationId,
            entityType: 'order',
            entityId: orderId,
            operation: 'KITCHEN_PRIORITY',
            payload: {
              priorityRank: parsed.data.priorityRank,
              expectedVersion: parsed.data.expectedVersion,
            },
            status: 'APPLIED',
            httpStatus: 200,
            responseBody: { order: updated },
            actorKey,
            serverVersion: updated.version,
          });
        }

        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      emitOrderUpdated(io, updated, db);
      res.json({ order: updated });
    }
  );

  return router;
}
