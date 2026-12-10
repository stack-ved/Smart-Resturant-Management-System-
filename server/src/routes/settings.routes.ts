import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  fromMinorUnits,
  toMinorUnits,
  UpdateRestaurantSettingsSchema,
  type OwnerOverviewMetrics,
  type RestaurantSettings,
} from '@rms/shared';
import type { AppConfig } from '../config/env.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import { bumpMenuVersion } from '../services/idempotency.service.js';
import {
  deleteUploadedAssetIfLocal,
  logoMemoryUpload,
  saveValidatedLogo,
} from '../security/upload.js';
import { getBusinessDayUtcRange, getCurrentBusinessDate } from '../utils/businessTime.js';

function mapSettingsRow(row: Record<string, unknown>): RestaurantSettings {
  return {
    id: String(row.id),
    restaurantName: String(row.restaurant_name),
    logoUrl: row.logo_url ? String(row.logo_url) : null,
    phone: String(row.phone ?? ''),
    whatsapp: String(row.whatsapp ?? ''),
    email: String(row.email ?? ''),
    address: String(row.address ?? ''),
    vatPercent: Number(row.vat_percent ?? 13),
    serviceChargeEnabled: Number(row.service_charge_enabled) === 1,
    serviceChargePercent: Number(row.service_charge_percent ?? 10),
    defaultLanguage: row.default_language === 'ne' ? 'ne' : 'en',
    receiptHeader: String(row.receipt_header ?? ''),
    receiptFooter: String(row.receipt_footer ?? ''),
    reservationDefaultDurationMinutes: Number(row.reservation_default_duration_minutes ?? 90),
    reservationSlotBufferMinutes: Number(row.reservation_slot_buffer_minutes ?? 0),
    updatedAt: String(row.updated_at),
  };
}

export function getRestaurantSettings(db: DatabaseSync): RestaurantSettings | null {
  const row = db
    .prepare("SELECT * FROM restaurant_settings WHERE id = 'default'")
    .get() as Record<string, unknown> | undefined;
  return row ? mapSettingsRow(row) : null;
}

export function createAdminSettingsRouter(
  db: DatabaseSync,
  config: AppConfig,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  router.get(
    '/overview',
    auth.requireRole('OWNER', 'ADMIN'),
    (_req: AuthenticatedRequest, res) => {
      const { startUtcIso, endUtcIso } = getBusinessDayUtcRange(getCurrentBusinessDate());

      const orderStats = db
        .prepare(`
          SELECT
            COUNT(*) AS total_orders,
            SUM(CASE WHEN status IN ('NEW', 'ACCEPTED', 'PREPARING', 'READY') THEN 1 ELSE 0 END) AS active_orders,
            SUM(CASE WHEN status IN ('SERVED', 'COMPLETED') THEN 1 ELSE 0 END) AS completed_orders
          FROM orders
        `)
        .get() as { total_orders: number; active_orders: number | null; completed_orders: number | null };

      const tableStats = db
        .prepare(`
          SELECT
            COUNT(*) AS total_active_tables,
            SUM(CASE WHEN status = 'OCCUPIED' THEN 1 ELSE 0 END) AS occupied_tables,
            SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available_tables,
            SUM(CASE WHEN status = 'MERGED' THEN 1 ELSE 0 END) AS merged_tables
          FROM restaurant_tables
          WHERE is_active = 1
        `)
        .get() as {
          total_active_tables: number;
          occupied_tables: number | null;
          available_tables: number | null;
          merged_tables: number | null;
        };

      const payRows = db
        .prepare(`
          SELECT p.status, p.amount, COALESCE(p.verified_at, p.created_at) AS eff_at
          FROM payments p
          JOIN bills b ON b.id = p.bill_id
          WHERE b.status != 'VOID'
        `)
        .all() as Array<{
          status: string;
          amount: number;
          eff_at: string;
        }>;

      let todayRevenueMinor = 0;
      let receivedPaymentsMinor = 0;
      let pendingPaymentsMinor = 0;

      for (const p of payRows) {
        const m = toMinorUnits(Number(p.amount ?? 0));
        if (p.status === 'VERIFIED') {
          receivedPaymentsMinor += m;
          if (p.eff_at >= startUtcIso && p.eff_at < endUtcIso) {
            todayRevenueMinor += m;
          }
        } else if (p.status === 'PENDING' || p.status === 'SUBMITTED_FOR_VERIFICATION') {
          pendingPaymentsMinor += m;
        }
      }

      const stockStats = db
        .prepare(`
          SELECT COUNT(*) AS low_stock_count
          FROM ingredients
          WHERE is_active = 1 AND current_quantity <= min_threshold
        `)
        .get() as { low_stock_count: number };

      const reviewStats = db
        .prepare(`
          SELECT COUNT(*) AS total_reviews, AVG(overall_rating) AS avg_rating
          FROM customer_reviews
        `)
        .get() as { total_reviews: number; avg_rating: number | null };

      const staffStats = db
        .prepare(`
          SELECT
            COUNT(*) AS total_staff,
            SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_staff
          FROM staff
        `)
        .get() as { total_staff: number; active_staff: number | null };

      const overview: OwnerOverviewMetrics = {
        totalOrders: Number(orderStats.total_orders ?? 0),
        activeOrders: Number(orderStats.active_orders ?? 0),
        completedOrders: Number(orderStats.completed_orders ?? 0),
        occupiedTables: Number(tableStats.occupied_tables ?? 0),
        availableTables: Number(tableStats.available_tables ?? 0),
        mergedTables: Number(tableStats.merged_tables ?? 0),
        totalActiveTables: Number(tableStats.total_active_tables ?? 0),
        todayRevenue: fromMinorUnits(todayRevenueMinor),
        pendingPayments: fromMinorUnits(pendingPaymentsMinor),
        receivedPayments: fromMinorUnits(receivedPaymentsMinor),
        lowStockIngredients: Number(stockStats.low_stock_count ?? 0),
        averageRating:
          reviewStats.avg_rating !== null && reviewStats.avg_rating !== undefined
            ? Math.round(Number(reviewStats.avg_rating) * 10) / 10
            : null,
        totalReviews: Number(reviewStats.total_reviews ?? 0),
        activeStaffCount: Number(staffStats.active_staff ?? 0),
        totalStaffCount: Number(staffStats.total_staff ?? 0),
      };

      res.json(overview);
    }
  );

  router.get(
    '/settings',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('restaurant.settings.read'),
    (_req, res) => {
      const settings = getRestaurantSettings(db);
      if (!settings) {
        res.status(404).json({ error: 'Restaurant settings not found' });
        return;
      }
      res.json(settings);
    }
  );

  router.put(
    '/settings',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('restaurant.settings.write'),
    (req: AuthenticatedRequest, res) => {
      const parsed = UpdateRestaurantSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid settings data', details: parsed.error.flatten() });
        return;
      }

      const data = parsed.data;
      const now = new Date().toISOString();
      const previous = getRestaurantSettings(db);

      db.prepare(`
        UPDATE restaurant_settings
        SET restaurant_name = ?,
            phone = ?,
            whatsapp = ?,
            email = ?,
            address = ?,
            vat_percent = ?,
            service_charge_enabled = ?,
            service_charge_percent = ?,
            default_language = ?,
            receipt_header = ?,
            receipt_footer = ?,
            reservation_default_duration_minutes = ?,
            reservation_slot_buffer_minutes = ?,
            updated_at = ?
        WHERE id = 'default'
      `).run(
        data.restaurantName,
        data.phone,
        data.whatsapp,
        data.email,
        data.address,
        data.vatPercent,
        data.serviceChargeEnabled ? 1 : 0,
        data.serviceChargePercent,
        data.defaultLanguage,
        data.receiptHeader,
        data.receiptFooter,
        data.reservationDefaultDurationMinutes ?? previous?.reservationDefaultDurationMinutes ?? 90,
        data.reservationSlotBufferMinutes ?? previous?.reservationSlotBufferMinutes ?? 0,
        now
      );

      const updated = getRestaurantSettings(db)!;
      bumpMenuVersion(db);
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'SETTINGS_UPDATED',
        entityType: 'restaurant_settings',
        entityId: 'default',
        details: {
          previousName: previous?.restaurantName,
          newName: updated.restaurantName,
          vatPercent: updated.vatPercent,
          serviceChargeEnabled: updated.serviceChargeEnabled,
          serviceChargePercent: updated.serviceChargePercent,
          defaultLanguage: updated.defaultLanguage,
        },
        ipAddress: req.ip ?? null,
      });

      io.emit('settings:updated', updated);
      res.json(updated);
    }
  );

  router.post(
    '/settings/logo',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('restaurant.settings.write'),
    (req, res, next) => {
      logoMemoryUpload.single('logo')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Invalid file upload' });
          return;
        }
        next();
      });
    },
    (req: AuthenticatedRequest, res) => {
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Logo image file is required (PNG, JPEG, or WebP, max 2MB)' });
        return;
      }

      const saved = saveValidatedLogo(config.uploadDir, req.file.buffer);
      if (!saved) {
        res.status(400).json({
          error: 'Unsupported or unsafe file format. Only valid PNG, JPEG, or WebP images are permitted.',
        });
        return;
      }

      const previous = getRestaurantSettings(db);
      const now = new Date().toISOString();

      db.prepare("UPDATE restaurant_settings SET logo_url = ?, updated_at = ? WHERE id = 'default'").run(
        saved.relativeUrl,
        now
      );

      if (previous?.logoUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, previous.logoUrl);
      }

      const updated = getRestaurantSettings(db)!;
      bumpMenuVersion(db);
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'RESTAURANT_LOGO_UPDATED',
        entityType: 'restaurant_settings',
        entityId: 'default',
        details: { logoUrl: updated.logoUrl, format: saved.format },
        ipAddress: req.ip ?? null,
      });

      io.emit('settings:updated', updated);
      res.json(updated);
    }
  );

  router.delete(
    '/settings/logo',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('restaurant.settings.write'),
    (req: AuthenticatedRequest, res) => {
      const previous = getRestaurantSettings(db);
      const now = new Date().toISOString();

      db.prepare("UPDATE restaurant_settings SET logo_url = NULL, updated_at = ? WHERE id = 'default'").run(
        now
      );

      if (previous?.logoUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, previous.logoUrl);
      }

      const updated = getRestaurantSettings(db)!;
      bumpMenuVersion(db);
      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'RESTAURANT_LOGO_REMOVED',
        entityType: 'restaurant_settings',
        entityId: 'default',
        ipAddress: req.ip ?? null,
      });

      io.emit('settings:updated', updated);
      res.json(updated);
    }
  );

  return router;
}
