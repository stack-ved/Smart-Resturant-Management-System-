import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  ApproveReservationSchema,
  AssignReservationTableSchema,
  CancelReservationSchema,
  CheckInReservationSchema,
  CreatePublicReservationSchema,
  RejectReservationSchema,
  UpdateReservationConfigSchema,
  UpdateReservationDetailsSchema,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  approveReservation,
  assignReservationTable,
  cancelReservation,
  checkInReservation,
  completeReservation,
  createPublicReservation,
  getReservationById,
  getReservationConfig,
  listReservationHistory,
  listReservations,
  rejectReservation,
  ReservationDomainError,
  resolveReservationByPublicToken,
  toPublicReservationView,
  updateReservationDetails,
} from '../services/reservation.service.js';

export const RESERVATION_TOKEN_HEADER = 'x-reservation-token';

function getReservationToken(req: Request): string | null {
  const h = req.headers[RESERVATION_TOKEN_HEADER];
  return typeof h === 'string' && h.trim().length > 0 ? h.trim() : null;
}

export function createPublicReservationRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  publicRateLimiter: ReturnType<typeof import('express-rate-limit').default>
) {
  const router = Router();

  router.post('/reservations', publicRateLimiter, (req, res) => {
    const parsed = CreatePublicReservationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid reservation data', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = createPublicReservation(db, io, parsed.data);
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      if (err instanceof ReservationDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.get('/reservations/current', (req, res) => {
    const token = getReservationToken(req);
    const numberQuery =
      typeof req.query.reservationNumber === 'string' && req.query.reservationNumber.trim()
        ? req.query.reservationNumber.trim()
        : undefined;

    if (!token) {
      res.status(401).json({ error: 'Private reservation tracking token is required' });
      return;
    }

    const rec = resolveReservationByPublicToken(db, token, numberQuery);
    if (!rec) {
      res.status(403).json({ error: 'Reservation not found or access denied' });
      return;
    }

    res.json({ reservation: toPublicReservationView(rec) });
  });

  router.post('/reservations/cancel', publicRateLimiter, (req, res) => {
    const token = getReservationToken(req);
    if (!token) {
      res.status(401).json({ error: 'Private reservation tracking token is required' });
      return;
    }

    const rec = resolveReservationByPublicToken(db, token);
    if (!rec) {
      res.status(403).json({ error: 'Reservation not found or access denied' });
      return;
    }

    const parsed = CancelReservationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Cancellation reason is required', details: parsed.error.flatten() });
      return;
    }

    try {
      const updated = cancelReservation(db, io, {
        reservationId: rec.id,
        reason: parsed.data.reason,
        expectedVersion: parsed.data.expectedVersion,
        actorType: 'CUSTOMER',
        actorName: rec.customerName,
      });
      res.json({ reservation: toPublicReservationView(updated) });
    } catch (err) {
      if (err instanceof ReservationDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  return router;
}

export function createAdminReservationRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/reservations/config',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.read'),
    (_req, res) => {
      res.json(getReservationConfig(db));
    }
  );

  router.put(
    '/reservations/config',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateReservationConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid reservation configuration', details: parsed.error.flatten() });
        return;
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE restaurant_settings
        SET reservation_default_duration_minutes = ?,
            reservation_slot_buffer_minutes = ?,
            updated_at = ?
        WHERE id = 'default'
      `).run(parsed.data.defaultDurationMinutes, parsed.data.slotBufferMinutes, now);

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'RESERVATION_CONFIG_UPDATED',
        entityType: 'restaurant_settings',
        entityId: 'default',
        details: parsed.data,
        ipAddress: req.ip ?? null,
      });

      res.json(getReservationConfig(db));
    }
  );

  router.get(
    '/reservations',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.read'),
    (req, res) => {
      const reservations = listReservations(db, {
        date: typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined,
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
        customerName:
          typeof req.query.customerName === 'string' && req.query.customerName
            ? req.query.customerName
            : undefined,
        phone: typeof req.query.phone === 'string' && req.query.phone ? req.query.phone : undefined,
      });
      res.json({ reservations });
    }
  );

  router.get(
    '/reservations/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.read'),
    (req, res) => {
      const rec = getReservationById(db, String(req.params.id));
      if (!rec) {
        res.status(404).json({ error: 'Reservation not found' });
        return;
      }
      const history = listReservationHistory(db, rec.id);
      res.json({ reservation: rec, history });
    }
  );

  router.post(
    '/reservations/:id/approve',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = ApproveReservationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid approval payload', details: parsed.error.flatten() });
        return;
      }

      try {
        const reservation = approveReservation(db, io, {
          reservationId: String(req.params.id),
          tableId: parsed.data.tableId,
          durationMinutes: parsed.data.durationMinutes,
          note: parsed.data.note,
          overrideConflict: parsed.data.overrideConflict,
          overrideReason: parsed.data.overrideReason,
          expectedVersion: parsed.data.expectedVersion,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/reservations/:id/reject',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = RejectReservationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Rejection reason is required', details: parsed.error.flatten() });
        return;
      }

      try {
        const reservation = rejectReservation(db, io, {
          reservationId: String(req.params.id),
          reason: parsed.data.reason,
          expectedVersion: parsed.data.expectedVersion,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.patch(
    '/reservations/:id/table',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = AssignReservationTableSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid table assignment', details: parsed.error.flatten() });
        return;
      }

      try {
        const reservation = assignReservationTable(db, io, {
          reservationId: String(req.params.id),
          tableId: parsed.data.tableId,
          overrideConflict: parsed.data.overrideConflict,
          overrideReason: parsed.data.overrideReason,
          expectedVersion: parsed.data.expectedVersion,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.patch(
    '/reservations/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateReservationDetailsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update data', details: parsed.error.flatten() });
        return;
      }

      try {
        const reservation = updateReservationDetails(db, io, {
          reservationId: String(req.params.id),
          ...parsed.data,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/reservations/:id/cancel',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CancelReservationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Cancellation reason is required', details: parsed.error.flatten() });
        return;
      }

      try {
        const reservation = cancelReservation(db, io, {
          reservationId: String(req.params.id),
          reason: parsed.data.reason,
          expectedVersion: parsed.data.expectedVersion,
          actorType: 'STAFF',
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
          actorName: req.session!.staff.fullName,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/reservations/:id/check-in',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CheckInReservationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid check-in request', details: parsed.error.flatten() });
        return;
      }

      try {
        const reservation = checkInReservation(db, io, {
          reservationId: String(req.params.id),
          tableId: parsed.data.tableId,
          overrideConflict: parsed.data.overrideConflict,
          overrideReason: parsed.data.overrideReason,
          expectedVersion: parsed.data.expectedVersion,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/reservations/:id/complete',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reservations.approve_reject'),
    (req: AuthenticatedRequest, res) => {
      const note = typeof req.body?.note === 'string' ? req.body.note : '';
      const expectedVersion =
        typeof req.body?.expectedVersion === 'number' ? req.body.expectedVersion : undefined;

      try {
        const reservation = completeReservation(db, io, {
          reservationId: String(req.params.id),
          note,
          expectedVersion,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  return router;
}

export function createWaiterReservationRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  // Waiters can view approved arriving reservations and check in guests, without approve/reject/edit permissions.
  router.get(
    '/reservations',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('reservations.read'),
    (req, res) => {
      const date = typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined;
      const approved = listReservations(db, { status: 'APPROVED', date }).map((r) => ({
        id: r.id,
        reservationNumber: r.reservationNumber,
        customerName: r.customerName,
        reservationDate: r.reservationDate,
        reservationTime: r.reservationTime,
        durationMinutes: r.durationMinutes,
        guestCount: r.guestCount,
        occasion: r.occasion,
        tableId: r.tableId,
        tableNumber: r.tableNumber,
        checkedInAt: r.checkedInAt,
        status: r.status,
      }));
      res.json({ reservations: approved });
    }
  );

  router.post(
    '/reservations/:id/check-in',
    auth.requireRole('WAITER', 'OWNER', 'ADMIN'),
    auth.requirePermission('tables.assign_occupancy'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CheckInReservationSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid check-in request' });
        return;
      }

      try {
        const reservation = checkInReservation(db, io, {
          reservationId: String(req.params.id),
          tableId: parsed.data.tableId,
          overrideConflict: parsed.data.overrideConflict,
          overrideReason: parsed.data.overrideReason,
          expectedVersion: parsed.data.expectedVersion,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json({ reservation: toPublicReservationView(reservation) });
      } catch (err) {
        if (err instanceof ReservationDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  return router;
}
