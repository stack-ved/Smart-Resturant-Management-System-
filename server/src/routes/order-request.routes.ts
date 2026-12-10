import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  CreateOrderChangeRequestSchema,
  DecideOrderChangeRequestSchema,
  OrderChangeRequestStatusSchema,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  createCustomerOrderChangeRequest,
  decideOrderChangeRequest,
  listOrderRequestsForCustomerSession,
  listOrderRequestsForStaff,
  OrderRequestDomainError,
} from '../services/order-request.service.js';
import { CUSTOMER_SESSION_HEADER, resolveCustomerSessionByToken } from './customer.routes.js';

function getCustomerToken(req: Request): string | null {
  const h = req.headers[CUSTOMER_SESSION_HEADER];
  return typeof h === 'string' && h.trim().length > 0 ? h.trim() : null;
}

export function createPublicOrderRequestRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  publicRateLimiter: ReturnType<typeof import('express-rate-limit').default>
) {
  const router = Router();

  router.get('/orders/requests', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    res.json({ requests: listOrderRequestsForCustomerSession(db, session.id) });
  });

  router.post('/orders/:id/requests', publicRateLimiter, (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const parsed = CreateOrderChangeRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid order change request', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = createCustomerOrderChangeRequest(db, io, {
        orderId: String(req.params.id),
        customerSessionId: session.id,
        requestType: parsed.data.requestType,
        reason: parsed.data.reason,
        items: parsed.data.items,
        clientMutationId: parsed.data.clientMutationId,
      });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      if (err instanceof OrderRequestDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  return router;
}

export function createStaffOrderRequestRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/order-requests',
    auth.requireRole('OWNER', 'ADMIN', 'CHEF', 'WAITER'),
    auth.requirePermission('orders.request_review'),
    (req, res) => {
      const parsedStatus = req.query.status
        ? OrderChangeRequestStatusSchema.safeParse(req.query.status)
        : null;
      const requests = listOrderRequestsForStaff(
        db,
        parsedStatus?.success ? parsedStatus.data : undefined
      );
      res.json({ requests });
    }
  );

  router.post(
    '/order-requests/:id/decide',
    auth.requireRole('OWNER', 'ADMIN', 'CHEF', 'WAITER'),
    auth.requirePermission('orders.request_review'),
    (req: AuthenticatedRequest, res) => {
      const parsed = DecideOrderChangeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid decision payload', details: parsed.error.flatten() });
        return;
      }

      const actor = req.session!.staff;
      try {
        const result = decideOrderChangeRequest(db, io, {
          requestId: String(req.params.id),
          decision: parsed.data.decision,
          decisionNote: parsed.data.decisionNote,
          expectedVersion: parsed.data.expectedVersion,
          staffId: actor.id,
          staffName: actor.fullName,
          staffRole: actor.role,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof OrderRequestDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  return router;
}
