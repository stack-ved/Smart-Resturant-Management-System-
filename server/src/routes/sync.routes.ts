import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { ResolveSyncConflictSchema } from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { resolveCustomerSessionByToken, CUSTOMER_SESSION_HEADER } from './customer.routes.js';
import { resolveSyncConflictDecision } from '../services/idempotency.service.js';

export function createSyncRouter(db: DatabaseSync) {
  const router = Router();

  router.post('/conflicts/resolve', (req: AuthenticatedRequest, res) => {
    const custToken = req.headers[CUSTOMER_SESSION_HEADER];
    const custSession =
      typeof custToken === 'string' && custToken.trim()
        ? resolveCustomerSessionByToken(db, custToken.trim())
        : null;

    if (!req.session && !custSession) {
      res.status(401).json({ error: 'Authentication required to record conflict resolution' });
      return;
    }

    const parsed = ResolveSyncConflictSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conflict resolution payload', details: parsed.error.flatten() });
      return;
    }

    resolveSyncConflictDecision(db, {
      ...parsed.data,
      actorStaffId: req.session?.staff.id ?? null,
      actorRole: req.session?.staff.role ?? null,
      customerSessionId: custSession?.id ?? null,
      ipAddress: req.ip ?? null,
    });

    res.json({ ok: true });
  });

  // Explicit guard preventing any offline queue from attempting financial verification or settlement
  router.post('/financial-blocked', (_req, res) => {
    res.status(403).json({
      error:
        'Cash confirmation, online payment verification, and refund settlement cannot be executed as offline mutations.',
      conflict: {
        conflictType: 'FINANCIAL_BLOCKED',
        message: 'Financial settlement requires live online server verification.',
        affectedEntityType: 'payment',
        affectedEntityId: 'offline-blocked',
        localAttempt: {},
        authoritativeState: null,
        resolutions: ['DISMISS'],
      },
    });
  });

  return router;
}
