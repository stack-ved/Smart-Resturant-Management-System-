import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { getFinancialReport } from '../services/reports.service.js';

export function createSystemRouter(
  db: DatabaseSync,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  // Public bootstrap settings (non-sensitive restaurant identity + language defaults)
  router.get('/public/restaurant', (_req, res) => {
    const row = db
      .prepare(`
        SELECT id, restaurant_name, logo_url, phone, whatsapp, email, address,
               vat_percent, service_charge_enabled, service_charge_percent,
               default_language, receipt_header, receipt_footer, updated_at
        FROM restaurant_settings WHERE id = 'default'
      `)
      .get() as Record<string, unknown> | undefined;

    if (!row) {
      res.status(404).json({ error: 'Settings not initialized' });
      return;
    }

    res.json({
      id: row.id,
      restaurantName: row.restaurant_name,
      logoUrl: row.logo_url,
      phone: row.phone,
      whatsapp: row.whatsapp,
      email: row.email,
      address: row.address,
      vatPercent: row.vat_percent,
      serviceChargeEnabled: row.service_charge_enabled === 1,
      serviceChargePercent: row.service_charge_percent,
      defaultLanguage: row.default_language,
      receiptHeader: row.receipt_header,
      receiptFooter: row.receipt_footer,
      updatedAt: row.updated_at,
    });
  });

  // Protected audit log preview (Owner / Admin only; strictly denied to Waiter/Chef)
  router.get(
    '/audit-logs',
    auth.requirePermission('audit.read'),
    (req: AuthenticatedRequest, res) => {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50)));
      const rows = db
        .prepare(`
          SELECT a.*, s.full_name AS actor_name
          FROM audit_logs a
          LEFT JOIN staff s ON s.id = a.actor_staff_id
          ORDER BY a.created_at DESC
          LIMIT ?
        `)
        .all(limit) as Array<Record<string, unknown>>;

      const logs = rows.map((r) => ({
        id: String(r.id),
        actorStaffId: r.actor_staff_id ? String(r.actor_staff_id) : null,
        actorName: r.actor_name ? String(r.actor_name) : null,
        actorRole: r.actor_role ? String(r.actor_role) : null,
        action: String(r.action),
        entityType: String(r.entity_type),
        entityId: r.entity_id ? String(r.entity_id) : null,
        details: (() => {
          try {
            return JSON.parse(String(r.details_json ?? '{}'));
          } catch {
            return {};
          }
        })(),
        ipAddress: r.ip_address ? String(r.ip_address) : null,
        createdAt: String(r.created_at),
      }));

      res.json({ logs });
    }
  );

  // Protected financial reports summary endpoint (Owner / Admin only; strictly denied to Waiter/Chef)
  router.get(
    '/reports/summary',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('reports.financial.read'),
    (_req, res) => {
      const report = getFinancialReport(db, { period: 'DAILY' });
      res.json({
        ...report,
        totalRevenue: report.totalPaymentsReceived,
      });
    }
  );

  return router;
}
