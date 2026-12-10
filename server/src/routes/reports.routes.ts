import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import { FinancialReportQuerySchema } from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  getFinancialReport,
  listFinancialAdjustments,
  ReportsDomainError,
  settleFinancialAdjustment,
} from '../services/reports.service.js';

export function createAdminReportsRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/reports/financial',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reports.financial.read'),
    (req, res) => {
      const parsed = FinancialReportQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid report query parameters', details: parsed.error.flatten() });
        return;
      }

      try {
        const report = getFinancialReport(db, parsed.data);
        res.json({ report });
      } catch (err) {
        if (err instanceof ReportsDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.get(
    '/financial-adjustments',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reports.financial.read'),
    (req, res) => {
      const status =
        req.query.status === 'PENDING' ||
        req.query.status === 'SETTLED' ||
        req.query.status === 'CLOSED'
          ? req.query.status
          : undefined;
      res.json({ adjustments: listFinancialAdjustments(db, status) });
    }
  );

  router.post(
    '/financial-adjustments/:id/settle',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (req: AuthenticatedRequest, res) => {
      const note = typeof req.body?.note === 'string' ? req.body.note : '';
      try {
        const adjustment = settleFinancialAdjustment(db, io, {
          adjustmentId: String(req.params.id),
          note,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.json({ adjustment });
      } catch (err) {
        if (err instanceof ReportsDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  return router;
}
