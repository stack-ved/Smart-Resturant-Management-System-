import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  ApplyDiscountSchema,
  ConfirmCashPaymentSchema,
  CreateCombinedBillSchema,
  CreateIndividualBillSchema,
  PaymentMethodSchema,
  SubmitCustomerPaymentSchema,
  UpdatePaymentConfigSchema,
  VerifyOnlinePaymentSchema,
} from '@rms/shared';
import type { AppConfig } from '../config/env.js';
import type { AuthenticatedRequest } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  applyDiscountToBill,
  BillingDomainError,
  buildReceiptDocument,
  confirmCashPayment,
  createBillForOrders,
  getAdminPaymentSummary,
  getBillById,
  listAdminBills,
  listAdminPayments,
  listBillsForCustomerSession,
  listPaymentConfigs,
  listPaymentVerifications,
  sanitizeBillForCustomer,
  sanitizeReceiptForCustomer,
  submitCustomerPayment,
  verifyOnlinePayment,
} from '../services/billing.service.js';
import {
  deleteUploadedAssetIfLocal,
  getPrivateEvidenceDir,
  imageMemoryUpload,
  savePrivateEvidenceImage,
  saveValidatedImage,
} from '../security/upload.js';
import { CUSTOMER_SESSION_HEADER, resolveCustomerSessionByToken } from './customer.routes.js';

function getCustomerToken(req: Request): string | null {
  const h = req.headers[CUSTOMER_SESSION_HEADER];
  return typeof h === 'string' && h.trim().length > 0 ? h.trim() : null;
}

export function createPublicBillingRouter(
  db: DatabaseSync,
  config: AppConfig,
  io: SocketIOServer,
  publicRateLimiter: ReturnType<typeof import('express-rate-limit').default>
) {
  const router = Router();

  router.get('/payment-methods', (_req, res) => {
    res.json({ methods: listPaymentConfigs(db, true) });
  });

  router.get('/bills', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    res.json({ bills: listBillsForCustomerSession(db, session.id) });
  });

  router.post('/bills/individual', publicRateLimiter, (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const parsed = CreateIndividualBillSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid bill request', details: parsed.error.flatten() });
      return;
    }

    const orderRow = db
      .prepare('SELECT id, table_id, customer_session_id FROM orders WHERE id = ? LIMIT 1')
      .get(parsed.data.orderId) as
      | { id: string; table_id: string; customer_session_id: string | null }
      | undefined;

    if (!orderRow) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (orderRow.customer_session_id !== session.id) {
      res.status(403).json({ error: 'Forbidden: you can only create a bill for your own order' });
      return;
    }

    try {
      const result = createBillForOrders(db, io, {
        billType: 'INDIVIDUAL',
        tableId: orderRow.table_id,
        orderIds: [orderRow.id],
        customerSessionId: session.id,
        clientMutationId: parsed.data.clientMutationId,
      });
      res.status(result.duplicate ? 200 : 201).json({
        ...result,
        bill: sanitizeBillForCustomer(result.bill, session.id),
      });
    } catch (err) {
      if (err instanceof BillingDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.post(
    '/payments/upload-evidence',
    publicRateLimiter,
    (req, res, next) => {
      const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
      if (!session) {
        res.status(401).json({ error: 'Valid customer table session required' });
        return;
      }
      imageMemoryUpload.single('evidence')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Invalid evidence upload' });
          return;
        }
        next();
      });
    },
    (req, res) => {
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'Evidence image file is required (PNG, JPEG, WebP)' });
        return;
      }
      const saved = savePrivateEvidenceImage(config.uploadDir, req.file.buffer);
      if (!saved) {
        res.status(400).json({ error: 'Unsupported or unsafe file format' });
        return;
      }
      res.status(201).json({ evidenceImageUrl: saved.apiUrl });
    }
  );

  router.post('/payments', publicRateLimiter, (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const parsed = SubmitCustomerPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payment payload', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = submitCustomerPayment(db, io, {
        ...parsed.data,
        customerSessionId: session.id,
        customerName: session.customer_name || 'Guest',
      });
      res.status(result.duplicate ? 200 : 201).json({
        ...result,
        bill: sanitizeBillForCustomer(result.bill, session.id),
      });
    } catch (err) {
      if (err instanceof BillingDomainError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.get('/receipts/:billId', (req, res) => {
    const session = resolveCustomerSessionByToken(db, getCustomerToken(req));
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const bill = getBillById(db, String(req.params.billId));
    if (!bill) {
      res.status(404).json({ error: 'Bill not found' });
      return;
    }

    const ownsBill =
      bill.customerSessionId === session.id ||
      bill.orders.some((o) => o.customerSessionId === session.id);

    if (!ownsBill) {
      res.status(403).json({ error: 'Forbidden: you cannot access another customer receipt' });
      return;
    }

    const receipt = buildReceiptDocument(db, bill.id);
    if (!receipt) {
      res.status(404).json({ error: 'Receipt not found' });
      return;
    }
    res.json({ receipt: sanitizeReceiptForCustomer(receipt, bill, session.id) });
  });

  return router;
}

export function createEvidenceRouter(db: DatabaseSync, config: AppConfig) {
  const router = Router();

  router.get('/:filename', (req: AuthenticatedRequest, res) => {
    const filename = path.basename(String(req.params.filename));
    const apiUrl = `/api/evidence/${filename}`;

    const isOwnerOrAdmin =
      req.session &&
      (req.session.staff.role === 'OWNER' || req.session.staff.role === 'ADMIN');

    let isOwningCustomer = false;
    let custSession: ReturnType<typeof resolveCustomerSessionByToken> = null;
    if (!isOwnerOrAdmin) {
      custSession = resolveCustomerSessionByToken(db, getCustomerToken(req));
      if (custSession) {
        const match = db
          .prepare(`
            SELECT p.id, p.submitted_by_customer_session_id, b.customer_session_id AS bill_session_id
            FROM payments p
            JOIN bills b ON b.id = p.bill_id
            WHERE p.evidence_image_url = ?
            LIMIT 1
          `)
          .get(apiUrl) as
          | {
              id: string;
              submitted_by_customer_session_id: string | null;
              bill_session_id: string | null;
            }
          | undefined;

        if (match) {
          isOwningCustomer = match.submitted_by_customer_session_id
            ? match.submitted_by_customer_session_id === custSession.id
            : match.bill_session_id === custSession.id;
        }
      }
    }

    if (!req.session && !custSession) {
      res.status(401).json({ error: 'Authentication required to access payment evidence' });
      return;
    }

    if (!isOwnerOrAdmin && !isOwningCustomer) {
      res.status(403).json({ error: 'Forbidden: unauthorized access to payment evidence' });
      return;
    }

    const fullPath = path.join(getPrivateEvidenceDir(config.uploadDir), filename);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Evidence file not found' });
      return;
    }
    res.sendFile(fullPath);
  });

  return router;
}

export function createAdminBillingRouter(
  db: DatabaseSync,
  config: AppConfig,
  io: SocketIOServer,
  auth: {
    requireRole: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requireRole'];
    requirePermission: ReturnType<typeof import('../middleware/auth.js').createAuthMiddleware>['requirePermission'];
  }
) {
  const router = Router();

  // --- Payment Method Configurations ---
  router.get(
    '/payment-configs',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.config.manage'),
    (_req, res) => {
      res.json({ configs: listPaymentConfigs(db, false) });
    }
  );

  router.put(
    '/payment-configs/:method',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.config.manage'),
    (req: AuthenticatedRequest, res) => {
      const methodParsed = PaymentMethodSchema.safeParse(req.params.method);
      if (!methodParsed.success) {
        res.status(400).json({ error: 'Invalid payment method' });
        return;
      }

      const parsed = UpdatePaymentConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid payment config', details: parsed.error.flatten() });
        return;
      }

      const d = parsed.data;
      const now = new Date().toISOString();
      const existing = listPaymentConfigs(db).find((c) => c.method === methodParsed.data);

      db.prepare(`
        UPDATE payment_configs
        SET is_enabled = ?, display_name_en = ?, display_name_ne = ?,
            account_name = ?, account_number = ?, bank_name = ?,
            qr_image_url = ?, instructions_en = ?, instructions_ne = ?, updated_at = ?
        WHERE method = ?
      `).run(
        d.isEnabled ? 1 : 0,
        d.displayNameEn,
        d.displayNameNe,
        d.accountName,
        d.accountNumber,
        d.bankName,
        d.qrImageUrl !== undefined ? d.qrImageUrl : existing?.qrImageUrl ?? null,
        d.instructionsEn,
        d.instructionsNe,
        now,
        methodParsed.data
      );

      recordAuditLog(db, {
        actorStaffId: req.session!.staff.id,
        actorRole: req.session!.staff.role,
        action: 'PAYMENT_CONFIG_UPDATED',
        entityType: 'payment_config',
        entityId: methodParsed.data,
        details: { isEnabled: d.isEnabled, accountNumber: d.accountNumber },
        ipAddress: req.ip ?? null,
      });

      const updated = listPaymentConfigs(db).find((c) => c.method === methodParsed.data)!;
      io.emit('payment-configs:updated', listPaymentConfigs(db, true));
      res.json({ config: updated });
    }
  );

  router.post(
    '/payment-configs/:method/qr',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.config.manage'),
    (req, res, next) => {
      imageMemoryUpload.single('qrImage')(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: err.message || 'Invalid QR upload' });
          return;
        }
        next();
      });
    },
    (req: AuthenticatedRequest, res) => {
      const methodParsed = PaymentMethodSchema.safeParse(req.params.method);
      if (!methodParsed.success) {
        res.status(400).json({ error: 'Invalid payment method' });
        return;
      }
      if (!req.file || !req.file.buffer) {
        res.status(400).json({ error: 'QR image file is required' });
        return;
      }
      const saved = saveValidatedImage(config.uploadDir, 'payment_qr', req.file.buffer);
      if (!saved) {
        res.status(400).json({ error: 'Unsupported or unsafe file format' });
        return;
      }

      const existing = listPaymentConfigs(db).find((c) => c.method === methodParsed.data);
      const now = new Date().toISOString();
      db.prepare('UPDATE payment_configs SET qr_image_url = ?, updated_at = ? WHERE method = ?').run(
        saved.relativeUrl,
        now,
        methodParsed.data
      );
      if (existing?.qrImageUrl) {
        deleteUploadedAssetIfLocal(config.uploadDir, existing.qrImageUrl);
      }
      io.emit('payment-configs:updated', listPaymentConfigs(db, true));
      res.json({ qrImageUrl: saved.relativeUrl });
    }
  );

  // --- Payments Oversight & Manual Verification ---
  router.get(
    '/payments/summary',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (_req, res) => {
      res.json(getAdminPaymentSummary(db));
    }
  );

  router.get(
    '/payments',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (req, res) => {
      const payments = listAdminPayments(db, {
        status: typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined,
        method: typeof req.query.method === 'string' && req.query.method ? req.query.method : undefined,
        date: typeof req.query.date === 'string' && req.query.date ? req.query.date : undefined,
        tableNumber:
          typeof req.query.tableNumber === 'string' && req.query.tableNumber
            ? req.query.tableNumber
            : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ payments });
    }
  );

  router.get(
    '/payments/:id/verifications',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (req, res) => {
      res.json({ verifications: listPaymentVerifications(db, String(req.params.id)) });
    }
  );

  router.post(
    '/payments/:id/verify',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (req: AuthenticatedRequest, res) => {
      const parsed = VerifyOnlinePaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid verification payload', details: parsed.error.flatten() });
        return;
      }

      try {
        const result = verifyOnlinePayment(db, io, {
          paymentId: String(req.params.id),
          decision: parsed.data.decision,
          note: parsed.data.note,
          staffId: req.session!.staff.id,
          staffName: req.session!.staff.fullName,
          staffRole: req.session!.staff.role,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof BillingDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/payments/:id/confirm-cash',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.confirm_cash'),
    (req: AuthenticatedRequest, res) => {
      const parsed = ConfirmCashPaymentSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid cash confirmation payload' });
        return;
      }
      try {
        const result = confirmCashPayment(db, io, {
          paymentId: String(req.params.id),
          note: parsed.data.note,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof BillingDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  // --- Bills, Combined Bills, Discounts, Receipts ---
  router.get(
    '/bills',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (req, res) => {
      const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
      res.json({ bills: listAdminBills(db, status) });
    }
  );

  router.post(
    '/bills/combined',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('billing.checkout_request'),
    (req: AuthenticatedRequest, res) => {
      const parsed = CreateCombinedBillSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid combined bill request', details: parsed.error.flatten() });
        return;
      }
      try {
        const result = createBillForOrders(db, io, {
          billType: 'COMBINED_TABLE',
          tableId: parsed.data.tableId,
          orderIds: parsed.data.orderIds,
          createdByStaffId: req.session!.staff.id,
          actorRole: req.session!.staff.role,
          clientMutationId: parsed.data.clientMutationId,
        });
        res.status(result.duplicate ? 200 : 201).json(result);
      } catch (err) {
        if (err instanceof BillingDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/bills/:id/discount',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('billing.discounts.apply'),
    (req: AuthenticatedRequest, res) => {
      const parsed = ApplyDiscountSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid discount payload', details: parsed.error.flatten() });
        return;
      }
      try {
        const bill = applyDiscountToBill(db, io, {
          billId: String(req.params.id),
          discountType: parsed.data.discountType,
          value: parsed.data.value,
          reason: parsed.data.reason,
          validUntil: parsed.data.validUntil ?? null,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.json({ bill });
      } catch (err) {
        if (err instanceof BillingDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.post(
    '/bills/:id/confirm-cash',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.confirm_cash'),
    (req: AuthenticatedRequest, res) => {
      const parsed = ConfirmCashPaymentSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid cash confirmation payload' });
        return;
      }
      try {
        const result = confirmCashPayment(db, io, {
          billId: String(req.params.id),
          note: parsed.data.note,
          staffId: req.session!.staff.id,
          staffRole: req.session!.staff.role,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof BillingDomainError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
    }
  );

  router.get(
    '/receipts/:billId',
    auth.requireRole('OWNER', 'ADMIN'),
    auth.requirePermission('payments.verify_online'),
    (req, res) => {
      const receipt = buildReceiptDocument(db, String(req.params.billId));
      if (!receipt) {
        res.status(404).json({ error: 'Receipt not found' });
        return;
      }
      res.json({ receipt });
    }
  );

  return router;
}
