import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  SubmitCustomerFeedbackSchema,
  UpdateFeedbackStatusSchema,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  FeedbackDomainError,
  getAdminFeedbackDashboard,
  listCustomerFeedbackForSession,
  submitCustomerFeedback,
  updateFeedbackStatus,
} from '../services/feedback.service.js';
import { CUSTOMER_SESSION_HEADER, resolveCustomerSessionByToken } from './customer.routes.js';

function getCustomerToken(req: Request): string | null {
  const h = req.headers[CUSTOMER_SESSION_HEADER];
  return typeof h === 'string' && h.trim().length > 0 ? h.trim() : null;
}

export function createPublicFeedbackRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  publicRateLimiter: ReturnType<typeof import('express-rate-limit').default>
) {
  const router = Router();

  router.get('/feedback/my', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    res.json({ reviews: listCustomerFeedbackForSession(db, session.id) });
  });

  router.post('/feedback', publicRateLimiter, (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const parsed = SubmitCustomerFeedbackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid feedback payload', details: parsed.error.flatten() });
      return;
    }

    try {
      const review = submitCustomerFeedback(db, io, {
        ...parsed.data,
        customerSessionId: session.id,
        customerName: session.customer_name || 'Guest',
      });
      res.status(201).json({ review });
    } catch (err) {
      if (err instanceof FeedbackDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  return router;
}

export function createAdminFeedbackRouter(
  db: DatabaseSync,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/feedback',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reviews.read'),
    (req, res) => {
      const ratingNum =
        typeof req.query.rating === 'string' && req.query.rating
          ? Number(req.query.rating)
          : undefined;

      const summary = getAdminFeedbackDashboard(db, {
        fromDate: typeof req.query.fromDate === 'string' && req.query.fromDate ? req.query.fromDate : undefined,
        toDate: typeof req.query.toDate === 'string' && req.query.toDate ? req.query.toDate : undefined,
        rating: Number.isInteger(ratingNum) ? ratingNum : undefined,
        menuItemId:
          typeof req.query.menuItemId === 'string' && req.query.menuItemId
            ? req.query.menuItemId
            : undefined,
        status:
          req.query.status === 'PUBLISHED' || req.query.status === 'HIDDEN'
            ? req.query.status
            : undefined,
      });

      res.json(summary);
    }
  );

  router.patch(
    '/feedback/:id/status',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reviews.read'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateFeedbackStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status value', details: parsed.error.flatten() });
        return;
      }

      try {
        const review = updateFeedbackStatus(db, {
          reviewId: String(req.params.id),
          status: parsed.data.status,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.json({ review });
      } catch (err) {
        if (err instanceof FeedbackDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  return router;
}
