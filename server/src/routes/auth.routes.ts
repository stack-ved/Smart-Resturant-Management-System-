import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import {
  getPermissionsForRole,
  type Language,
  type StaffRole,
} from '@rms/shared';
import type { AppConfig } from '../config/env.js';
import {
  SESSION_COOKIE_NAME,
  toPublicStaffProfile,
  type AuthenticatedRequest,
  type StaffRow,
} from '../middleware/auth.js';
import { generateOpaqueToken, hashToken, verifyPin } from '../security/pin.js';
import { recordAuditLog } from '../services/audit.service.js';

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  pin: z.string().regex(/^\d{4,8}$/, 'PIN must be 4 to 8 digits'),
  portal: z.enum(['ADMIN', 'KITCHEN', 'WAITER']).optional(),
});

const SelectChefSchema = z.object({
  chefId: z.string().uuid(),
  pin: z.string().regex(/^\d{4,8}$/).optional(),
});

const LanguageUpdateSchema = z.object({
  language: z.enum(['en', 'ne']),
});

export function createAuthRouter(
  db: DatabaseSync,
  config: AppConfig,
  auth: {
    requireAuth: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireAuth'];
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
  },
  loginRateLimiter: ReturnType<typeof import('express-rate-limit').default>
) {
  const router = Router();

  router.post('/login', loginRateLimiter, (req, res) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid login payload', details: parsed.error.flatten() });
      return;
    }

    const { username, pin, portal } = parsed.data;
    const staffRow = db
      .prepare('SELECT * FROM staff WHERE lower(username) = lower(?) LIMIT 1')
      .get(username) as StaffRow | undefined;

    if (!staffRow) {
      recordAuditLog(db, {
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'staff',
        details: { username, reason: 'USER_NOT_FOUND' },
        ipAddress: req.ip ?? null,
      });
      res.status(401).json({ error: 'Invalid username or PIN' });
      return;
    }

    if (staffRow.is_active !== 1) {
      recordAuditLog(db, {
        actorStaffId: staffRow.id,
        actorRole: staffRow.role,
        action: 'AUTH_LOGIN_BLOCKED_DISABLED',
        entityType: 'staff',
        entityId: staffRow.id,
        ipAddress: req.ip ?? null,
      });
      res.status(403).json({ error: 'This staff account is disabled' });
      return;
    }

    if (!verifyPin(pin, staffRow.pin_hash)) {
      recordAuditLog(db, {
        actorStaffId: staffRow.id,
        actorRole: staffRow.role,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'staff',
        entityId: staffRow.id,
        details: { reason: 'INVALID_PIN' },
        ipAddress: req.ip ?? null,
      });
      res.status(401).json({ error: 'Invalid username or PIN' });
      return;
    }

    // Portal-role alignment checks so a Waiter cannot sign into Owner/Admin portal directly, etc.
    const roleAllowedForPortal: Record<NonNullable<typeof portal>, StaffRole[]> = {
      ADMIN: ['OWNER', 'ADMIN'],
      KITCHEN: ['CHEF', 'OWNER', 'ADMIN'],
      WAITER: ['WAITER', 'OWNER', 'ADMIN'],
    };

    if (portal && !roleAllowedForPortal[portal].includes(staffRow.role)) {
      res.status(403).json({
        error: `Role ${staffRow.role} cannot sign into the ${portal} portal`,
      });
      return;
    }

    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashToken(rawToken);
    const sessionId = crypto.randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.sessionTtlHours * 60 * 60 * 1000).toISOString();
    const activeChefId = staffRow.role === 'CHEF' ? staffRow.id : null;

    db.prepare(`
      INSERT INTO staff_sessions (
        id, token_hash, staff_id, active_chef_id, ip_address, user_agent, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      tokenHash,
      staffRow.id,
      activeChefId,
      req.ip ?? null,
      req.get('user-agent') ?? null,
      expiresAt,
      now.toISOString()
    );

    recordAuditLog(db, {
      actorStaffId: staffRow.id,
      actorRole: staffRow.role,
      action: 'AUTH_LOGIN_SUCCESS',
      entityType: 'staff_session',
      entityId: sessionId,
      details: { portal: portal ?? null },
      ipAddress: req.ip ?? null,
    });

    res.cookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.nodeEnv === 'production',
      expires: new Date(expiresAt),
      path: '/',
    });

    const profile = toPublicStaffProfile(staffRow);
    res.json({
      sessionId,
      staff: profile,
      activeChef: staffRow.role === 'CHEF' ? profile : null,
      permissions: getPermissionsForRole(staffRow.role),
      expiresAt,
    });
  });

  router.post('/logout', auth.requireAuth, (req: AuthenticatedRequest, res) => {
    const session = req.session!;
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE staff_sessions SET revoked_at = ? WHERE id = ?').run(
      nowIso,
      session.sessionId
    );
    recordAuditLog(db, {
      actorStaffId: session.staff.id,
      actorRole: session.staff.role,
      action: 'AUTH_LOGOUT',
      entityType: 'staff_session',
      entityId: session.sessionId,
      ipAddress: req.ip ?? null,
    });
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', (req: AuthenticatedRequest, res) => {
    if (!req.session) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    res.json(req.session);
  });

  router.patch('/language', auth.requireAuth, (req: AuthenticatedRequest, res) => {
    const parsed = LanguageUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid language' });
      return;
    }
    const lang: Language = parsed.data.language;
    const nowIso = new Date().toISOString();
    db.prepare('UPDATE staff SET preferred_language = ?, updated_at = ? WHERE id = ?').run(
      lang,
      nowIso,
      req.session!.staff.id
    );
    res.json({ ok: true, preferredLanguage: lang });
  });

  // Shared kitchen terminal: list active chefs so kitchen staff can identify/switch active chef
  router.get(
    '/kitchen/chefs',
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    (_req, res) => {
      const rows = db
        .prepare(
          'SELECT * FROM staff WHERE role = ? AND is_active = 1 ORDER BY full_name ASC'
        )
        .all('CHEF') as unknown as StaffRow[];
      res.json({ chefs: rows.map(toPublicStaffProfile) });
    }
  );

  // Switch active chef on shared kitchen login (requires chef's PIN unless selecting own logged-in chef)
  router.post(
    '/kitchen/select-chef',
    auth.requireRole('CHEF', 'OWNER', 'ADMIN'),
    (req: AuthenticatedRequest, res) => {
      const parsed = SelectChefSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid chef selection payload' });
        return;
      }

      const { chefId, pin } = parsed.data;
      const chefRow = db
        .prepare('SELECT * FROM staff WHERE id = ? AND role = ? AND is_active = 1 LIMIT 1')
        .get(chefId, 'CHEF') as StaffRow | undefined;

      if (!chefRow) {
        res.status(404).json({ error: 'Active chef not found' });
        return;
      }

      const session = req.session!;
      const isSelfChef = session.staff.id === chefRow.id;
      const isOwnerOrAdmin = session.staff.role === 'OWNER' || session.staff.role === 'ADMIN';

      if (!isSelfChef && !isOwnerOrAdmin) {
        if (!pin || !verifyPin(pin, chefRow.pin_hash)) {
          res.status(401).json({ error: 'Chef PIN required to switch active chef' });
          return;
        }
      }

      db.prepare('UPDATE staff_sessions SET active_chef_id = ? WHERE id = ?').run(
        chefRow.id,
        session.sessionId
      );

      recordAuditLog(db, {
        actorStaffId: session.staff.id,
        actorRole: session.staff.role,
        action: 'KITCHEN_ACTIVE_CHEF_CHANGED',
        entityType: 'staff_session',
        entityId: session.sessionId,
        details: { activeChefId: chefRow.id, activeChefName: chefRow.full_name },
        ipAddress: req.ip ?? null,
      });

      res.json({ activeChef: toPublicStaffProfile(chefRow) });
    }
  );

  return router;
}
