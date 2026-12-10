import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  canMutateStaffMember,
  ChangeStaffPinSchema,
  CreateStaffSchema,
  UpdateStaffSchema,
} from '@rms/shared';
import {
  toPublicStaffProfile,
  type AuthenticatedRequest,
  type StaffRow,
} from '../middleware/auth.js';
import { hashPin } from '../security/pin.js';
import { recordAuditLog } from '../services/audit.service.js';

export function createAdminStaffRouter(
  db: DatabaseSync,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('staff.read'),
    (_req, res) => {
      const rows = db
        .prepare(`
          SELECT id, username, full_name, role, is_primary_owner, is_active, preferred_language, created_at, updated_at
          FROM staff
          ORDER BY is_primary_owner DESC,
            CASE role WHEN 'OWNER' THEN 1 WHEN 'ADMIN' THEN 2 WHEN 'CHEF' THEN 3 ELSE 4 END,
            full_name ASC
        `)
        .all() as unknown as StaffRow[];

      res.json({ staff: rows.map(toPublicStaffProfile) });
    }
  );

  router.post(
    '/',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('staff.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CreateStaffSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid staff details', details: parsed.error.flatten() });
        return;
      }

      const actor = req.session!.staff;
      const { username, fullName, role, pin, preferredLanguage } = parsed.data;

      if (role === 'OWNER' && actor.role !== 'OWNER') {
        res.status(403).json({ error: 'Only an Owner can create another Owner account' });
        return;
      }

      const existing = db
        .prepare('SELECT id FROM staff WHERE lower(username) = lower(?) LIMIT 1')
        .get(username) as { id: string } | undefined;

      if (existing) {
        res.status(409).json({ error: 'A staff account with this username already exists' });
        return;
      }

      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      const pinHash = hashPin(pin);

      db.prepare(`
        INSERT INTO staff (
          id, username, full_name, role, pin_hash,
          is_primary_owner, is_active, preferred_language, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?)
      `).run(id, username, fullName, role, pinHash, preferredLanguage, now, now);

      const createdRow = db
        .prepare('SELECT id, username, full_name, role, is_primary_owner, is_active, preferred_language, created_at, updated_at FROM staff WHERE id = ?')
        .get(id) as unknown as StaffRow;

      recordAuditLog(db, {
        actorStaffId: actor.id,
        actorRole: actor.role,
        action: 'STAFF_CREATED',
        entityType: 'staff',
        entityId: id,
        details: { username, fullName, role },
        ipAddress: req.ip ?? null,
      });

      res.status(201).json({ staff: toPublicStaffProfile(createdRow) });
    }
  );

  router.patch(
    '/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('staff.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateStaffSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update payload', details: parsed.error.flatten() });
        return;
      }

      const targetRow = db
        .prepare('SELECT * FROM staff WHERE id = ? LIMIT 1')
        .get(String(req.params.id)) as StaffRow | undefined;

      if (!targetRow) {
        res.status(404).json({ error: 'Staff member not found' });
        return;
      }

      const actor = req.session!.staff;
      const target = toPublicStaffProfile(targetRow);
      const { fullName, role, isActive, preferredLanguage } = parsed.data;

      const check = canMutateStaffMember(actor, target, role);
      if (!check.allowed) {
        res.status(403).json({ error: check.reason });
        return;
      }

      if (target.isPrimaryOwner) {
        if (role && role !== 'OWNER') {
          res.status(403).json({ error: 'Primary owner role cannot be changed' });
          return;
        }
        if (isActive === false) {
          res.status(403).json({ error: 'Primary owner account cannot be disabled' });
          return;
        }
      }

      if (actor.id === target.id && isActive === false) {
        res.status(400).json({ error: 'You cannot disable your own active account' });
        return;
      }

      const now = new Date().toISOString();
      const nextFullName = fullName ?? targetRow.full_name;
      const nextRole = role ?? targetRow.role;
      const nextIsActive = isActive !== undefined ? (isActive ? 1 : 0) : targetRow.is_active;
      const nextLang = preferredLanguage ?? targetRow.preferred_language;

      db.exec('BEGIN IMMEDIATE;');
      try {
        db.prepare(`
          UPDATE staff
          SET full_name = ?, role = ?, is_active = ?, preferred_language = ?, updated_at = ?
          WHERE id = ?
        `).run(nextFullName, nextRole, nextIsActive, nextLang, now, target.id);

        if (nextIsActive === 0) {
          db.prepare('UPDATE staff_sessions SET revoked_at = ? WHERE staff_id = ? AND revoked_at IS NULL').run(
            now,
            target.id
          );
        }
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }

      const updatedRow = db
        .prepare('SELECT id, username, full_name, role, is_primary_owner, is_active, preferred_language, created_at, updated_at FROM staff WHERE id = ?')
        .get(target.id) as unknown as StaffRow;

      recordAuditLog(db, {
        actorStaffId: actor.id,
        actorRole: actor.role,
        action:
          isActive === false
            ? 'STAFF_DISABLED'
            : isActive === true && targetRow.is_active === 0
              ? 'STAFF_ENABLED'
              : 'STAFF_UPDATED',
        entityType: 'staff',
        entityId: target.id,
        details: {
          username: target.username,
          previousRole: target.role,
          newRole: nextRole,
          isActive: nextIsActive === 1,
        },
        ipAddress: req.ip ?? null,
      });

      res.json({ staff: toPublicStaffProfile(updatedRow) });
    }
  );

  router.post(
    '/:id/pin',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('staff.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = ChangeStaffPinSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'PIN must be 4 to 8 numeric digits', details: parsed.error.flatten() });
        return;
      }

      const targetRow = db
        .prepare('SELECT * FROM staff WHERE id = ? LIMIT 1')
        .get(String(req.params.id)) as StaffRow | undefined;

      if (!targetRow) {
        res.status(404).json({ error: 'Staff member not found' });
        return;
      }

      const actor = req.session!.staff;
      const target = toPublicStaffProfile(targetRow);
      const check = canMutateStaffMember(actor, target);
      if (!check.allowed) {
        res.status(403).json({ error: check.reason });
        return;
      }

      const newHash = hashPin(parsed.data.pin);
      const now = new Date().toISOString();

      db.prepare('UPDATE staff SET pin_hash = ?, updated_at = ? WHERE id = ?').run(
        newHash,
        now,
        target.id
      );

      recordAuditLog(db, {
        actorStaffId: actor.id,
        actorRole: actor.role,
        action: 'STAFF_PIN_CHANGED',
        entityType: 'staff',
        entityId: target.id,
        details: { username: target.username },
        ipAddress: req.ip ?? null,
      });

      res.json({ ok: true });
    }
  );

  return router;
}
