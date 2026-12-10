import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  AdjustStockSchema,
  CreateIngredientSchema,
  UpdateIngredientSchema,
} from '@rms/shared';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import {
  adjustIngredientStock,
  createIngredient,
  InventoryDomainError,
  listIngredients,
  listInventoryMovements,
  listLowStockAlerts,
  updateIngredient,
} from '../services/inventory.service.js';

export function createAdminInventoryRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/inventory',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.read'),
    (req, res) => {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const activeOnly = req.query.activeOnly === 'true';
      const lowStockOnly = req.query.lowStockOnly === 'true';

      const ingredients = listIngredients(db, { search, activeOnly, lowStockOnly });
      const activeAlerts = listLowStockAlerts(db, 'ACTIVE');
      const allAlerts = listLowStockAlerts(db);
      const recentMovements = listInventoryMovements(db, { limit: 60 });

      res.json({
        ingredients,
        activeAlerts,
        alerts: allAlerts,
        movements: recentMovements,
        lowStockCount: activeAlerts.length,
      });
    }
  );

  router.post(
    '/inventory/ingredients',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CreateIngredientSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid ingredient data', details: parsed.error.flatten() });
        return;
      }

      try {
        const ingredient = createIngredient(db, io, {
          ...parsed.data,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.status(201).json({ ingredient });
      } catch (err) {
        if (err instanceof InventoryDomainError) {
          res.status(err.status).json({
            error: err.message,
            ...(err.conflict ? { conflict: err.conflict } : {}),
          });
          return;
        }
        throw err;
      }
    }
  );

  router.patch(
    '/inventory/ingredients/:id',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateIngredientSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid update data', details: parsed.error.flatten() });
        return;
      }

      try {
        const ingredient = updateIngredient(db, io, {
          id: String(req.params.id),
          ...parsed.data,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.json({ ingredient });
      } catch (err) {
        if (err instanceof InventoryDomainError) {
          res.status(err.status).json({
            error: err.message,
            ...(err.conflict ? { conflict: err.conflict } : {}),
          });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/inventory/ingredients/:id/adjust',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.manage'),
    (req: AuthenticatedRequest, res) => {
      const parsed = AdjustStockSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid stock adjustment data', details: parsed.error.flatten() });
        return;
      }

      try {
        const result = adjustIngredientStock(db, io, {
          ingredientId: String(req.params.id),
          ...parsed.data,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        if (err instanceof InventoryDomainError) {
          res.status(err.status).json({
            error: err.message,
            ...(err.conflict ? { conflict: err.conflict } : {}),
          });
          return;
        }
        throw err;
      }
    }
  );

  router.get(
    '/inventory/ingredients/:id/movements',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.read'),
    (req, res) => {
      const movements = listInventoryMovements(db, {
        ingredientId: String(req.params.id),
        limit: Number(req.query.limit ?? 100),
      });
      res.json({ movements });
    }
  );

  router.get(
    '/inventory/movements',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.read'),
    (req, res) => {
      const movements = listInventoryMovements(db, {
        limit: Number(req.query.limit ?? 100),
      });
      res.json({ movements });
    }
  );

  router.get(
    '/inventory/alerts',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('inventory.read'),
    (req, res) => {
      const status =
        req.query.status === 'ACTIVE' || req.query.status === 'RESOLVED'
          ? req.query.status
          : undefined;
      res.json({ alerts: listLowStockAlerts(db, status) });
    }
  );

  return router;
}
