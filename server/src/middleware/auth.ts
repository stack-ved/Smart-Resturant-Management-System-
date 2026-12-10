import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  getPermissionsForRole,
  hasPermission,
  type Language,
  type Permission,
  type PublicStaffProfile,
  type SessionInfo,
  type StaffRole,
} from '@rms/shared';
import { hashToken } from '../security/pin.js';

export const SESSION_COOKIE_NAME = 'rms_session';

export interface StaffRow {
  id: string;
  username: string;
  full_name: string;
  role: StaffRole;
  pin_hash: string;
  is_primary_owner: number;
  is_active: number;
  preferred_language: Language;
  created_at: string;
  updated_at: string;
}

export function toPublicStaffProfile(row: StaffRow): PublicStaffProfile {
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name,
    role: row.role,
    isPrimaryOwner: row.is_primary_owner === 1,
    isActive: row.is_active === 1,
    preferredLanguage: row.preferred_language,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface AuthenticatedRequest extends Request {
  session?: SessionInfo;
}

function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0) return token;
  }
  return null;
}

export function resolveSessionFromDb(db: DatabaseSync, rawToken: string): SessionInfo | null {
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();

  const sessionRow = db
    .prepare(`
      SELECT
        s.id AS session_id,
        s.expires_at,
        s.active_chef_id,
        st.id, st.username, st.full_name, st.role, st.pin_hash,
        st.is_primary_owner, st.is_active, st.preferred_language,
        st.created_at, st.updated_at
      FROM staff_sessions s
      JOIN staff st ON st.id = s.staff_id
      WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > ?
      LIMIT 1
    `)
    .get(tokenHash, nowIso) as
    | (StaffRow & { session_id: string; expires_at: string; active_chef_id: string | null })
    | undefined;

  if (!sessionRow || sessionRow.is_active !== 1) {
    return null;
  }

  let activeChef: PublicStaffProfile | null = null;
  if (sessionRow.active_chef_id) {
    const chefRow = db
      .prepare('SELECT * FROM staff WHERE id = ? AND role = ? AND is_active = 1 LIMIT 1')
      .get(sessionRow.active_chef_id, 'CHEF') as StaffRow | undefined;
    if (chefRow) {
      activeChef = toPublicStaffProfile(chefRow);
    }
  } else if (sessionRow.role === 'CHEF') {
    activeChef = toPublicStaffProfile(sessionRow);
  }

  return {
    sessionId: sessionRow.session_id,
    staff: toPublicStaffProfile(sessionRow),
    activeChef,
    permissions: getPermissionsForRole(sessionRow.role),
    expiresAt: sessionRow.expires_at,
  };
}

export function createAuthMiddleware(db: DatabaseSync) {
  function attachSession(req: AuthenticatedRequest, _res: Response, next: NextFunction) {
    const token = extractSessionToken(req);
    if (token) {
      req.session = resolveSessionFromDb(db, token) ?? undefined;
    }
    next();
  }

  function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    if (!req.session) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    next();
  }

  function requirePermission(permission: Permission) {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.session) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!hasPermission(req.session.staff.role, permission)) {
        res.status(403).json({
          error: 'Forbidden: insufficient permissions',
          requiredPermission: permission,
        });
        return;
      }
      next();
    };
  }

  function requireRole(...roles: StaffRole[]) {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      if (!req.session) {
        res.status(401).json({ error: 'Authentication required' });
        return;
      }
      if (!roles.includes(req.session.staff.role)) {
        res.status(403).json({
          error: 'Forbidden: role not permitted',
          allowedRoles: roles,
        });
        return;
      }
      next();
    };
  }

  return { attachSession, requireAuth, requirePermission, requireRole };
}
