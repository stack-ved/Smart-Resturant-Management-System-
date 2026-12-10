import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  listCustomerNotifications,
  listStaffNotifications,
  markAllCustomerNotificationsRead,
  markAllStaffNotificationsRead,
  markCustomerNotificationRead,
  markStaffNotificationRead,
  NotificationDomainError,
} from '../services/notification.service.js';
import { CUSTOMER_SESSION_HEADER, resolveCustomerSessionByToken } from './customer.routes.js';

function getCustomerToken(req: Request): string | null {
  const h = req.headers[CUSTOMER_SESSION_HEADER];
  return typeof h === 'string' && h.trim().length > 0 ? h.trim() : null;
}

export function createStaffNotificationRouter(
  db: DatabaseSync,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
  }
) {
  const router = Router();

  router.get(
    '/notifications',
    auth.requireRole('OWNER', 'ADMIN', 'CHEF', 'WAITER'),
    (req: AuthenticatedRequest, res) => {
      const limit = Number(req.query.limit ?? 40);
      const unreadOnly = req.query.unreadOnly === 'true';
      const staff = req.session!.staff;
      res.json(
        listStaffNotifications(db, { id: staff.id, role: staff.role }, { limit, unreadOnly })
      );
    }
  );

  router.patch(
    '/notifications/:id/read',
    auth.requireRole('OWNER', 'ADMIN', 'CHEF', 'WAITER'),
    (req: AuthenticatedRequest, res) => {
      const staff = req.session!.staff;
      try {
        const notification = markStaffNotificationRead(
          db,
          { id: staff.id, role: staff.role },
          String(req.params.id)
        );
        res.json({ notification });
      } catch (err) {
        if (err instanceof NotificationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/notifications/read-all',
    auth.requireRole('OWNER', 'ADMIN', 'CHEF', 'WAITER'),
    (req: AuthenticatedRequest, res) => {
      const staff = req.session!.staff;
      const result = markAllStaffNotificationsRead(db, { id: staff.id, role: staff.role });
      res.json(result);
    }
  );

  return router;
}

export function createPublicNotificationRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/notifications', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    const limit = Number(req.query.limit ?? 40);
    res.json(listCustomerNotifications(db, session.id, limit));
  });

  router.patch('/notifications/:id/read', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    try {
      const notification = markCustomerNotificationRead(db, session.id, String(req.params.id));
      res.json({ notification });
    } catch (err) {
      if (err instanceof NotificationDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post('/notifications/read-all', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    res.json(markAllCustomerNotificationsRead(db, session.id));
  });

  return router;
}
