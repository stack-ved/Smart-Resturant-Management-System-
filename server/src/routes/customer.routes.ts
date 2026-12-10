import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  PlaceCustomerOrderSchema,
  StartCustomerSessionSchema,
  UpdateCustomerSessionDetailsSchema,
  type CustomerSessionProfile,
} from '@rms/shared';
import { generateOpaqueToken, hashToken } from '../security/pin.js';
import { getRestaurantSettings } from './settings.routes.js';
import { listCategoriesFromDb, listMenuItemsFromDb } from './menu.routes.js';
import { getCurrentMenuVersion } from '../services/idempotency.service.js';
import {
  createValidatedOrder,
  listCustomerOrdersForSession,
  OrderDomainError,
  toCustomerOrderView,
} from '../services/order.service.js';

export const CUSTOMER_SESSION_HEADER = 'x-customer-session';

interface CustomerSessionRow {
  id: string;
  table_id: string;
  table_number: string;
  merged_into_table_id: string | null;
  merged_into_table_number: string | null;
  table_is_active: number;
  customer_name: string;
  customer_phone: string;
  language: 'en' | 'ne';
  created_at: string;
  closed_at: string | null;
}

export function resolveCustomerSessionByToken(
  db: DatabaseSync,
  rawToken: string | undefined | null
): CustomerSessionRow | null {
  if (!rawToken || rawToken.trim().length < 16) {
    return null;
  }
  const tokenHash = hashToken(rawToken.trim());
  const row = db
    .prepare(`
      SELECT
        cs.id, cs.table_id, cs.customer_name, cs.customer_phone, cs.language, cs.created_at, cs.closed_at,
        t.table_number, t.is_active AS table_is_active, t.merged_into_table_id,
        pt.table_number AS merged_into_table_number
      FROM customer_sessions cs
      JOIN restaurant_tables t ON t.id = cs.table_id
      LEFT JOIN restaurant_tables pt ON pt.id = t.merged_into_table_id
      WHERE cs.session_token_hash = ? AND cs.closed_at IS NULL
      LIMIT 1
    `)
    .get(tokenHash) as CustomerSessionRow | undefined;

  if (!row || row.table_is_active !== 1) {
    return null;
  }
  return row;
}

function toCustomerSessionProfile(row: CustomerSessionRow): CustomerSessionProfile {
  return {
    id: row.id,
    tableId: row.table_id,
    tableNumber: row.table_number,
    effectiveTableId: row.merged_into_table_id ?? row.table_id,
    effectiveTableNumber: row.merged_into_table_number ?? row.table_number,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    language: row.language,
    createdAt: row.created_at,
  };
}

function getCustomerTokenFromRequest(req: Request): string | null {
  const header = req.headers[CUSTOMER_SESSION_HEADER];
  if (typeof header === 'string' && header.trim().length > 0) {
    return header.trim();
  }
  return null;
}

export function createPublicCustomerRouter(
  db: DatabaseSync,
  io: SocketIOServer,
  publicRateLimiter: ReturnType<typeof import('express-rate-limit').default>
) {
  const router = Router();

  router.get('/menu', publicRateLimiter, (_req, res) => {
    const categories = listCategoriesFromDb(db, true);
    const items = listMenuItemsFromDb(db, { publicOnly: true });
    const settings = getRestaurantSettings(db);
    const menuVersion = getCurrentMenuVersion(db);

    res.json({
      menuVersion,
      categories,
      items,
      billingConfig: {
        vatPercent: settings?.vatPercent ?? 13,
        serviceChargeEnabled: settings?.serviceChargeEnabled ?? false,
        serviceChargePercent: settings?.serviceChargePercent ?? 10,
      },
    });
  });

  router.post('/customer-sessions', publicRateLimiter, (req, res) => {
    const parsed = StartCustomerSessionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid session request', details: parsed.error.flatten() });
      return;
    }

    const tokenHash = hashToken(parsed.data.qrToken);
    const tableRow = db
      .prepare(`
        SELECT t.id, t.is_active
        FROM table_qr_tokens q
        JOIN restaurant_tables t ON t.id = q.table_id
        WHERE q.qr_token_hash = ?
        LIMIT 1
      `)
      .get(tokenHash) as { id: string; is_active: number } | undefined;

    if (!tableRow) {
      res.status(404).json({ error: 'Invalid or expired table QR code' });
      return;
    }
    if (tableRow.is_active !== 1) {
      res.status(403).json({ error: 'This table is currently inactive' });
      return;
    }

    const sessionId = crypto.randomUUID();
    const rawSessionToken = generateOpaqueToken(32);
    const sessionTokenHash = hashToken(rawSessionToken);
    const now = new Date().toISOString();

    db.prepare(`
      INSERT INTO customer_sessions (
        id, table_id, session_token_hash, customer_name, customer_phone, language, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      tableRow.id,
      sessionTokenHash,
      parsed.data.customerName ?? '',
      parsed.data.customerPhone ?? '',
      parsed.data.language,
      now
    );

    const session = resolveCustomerSessionByToken(db, rawSessionToken)!;
    res.status(201).json({
      sessionToken: rawSessionToken,
      session: toCustomerSessionProfile(session),
    });
  });

  router.get('/customer-sessions/current', (req, res) => {
    const token = getCustomerTokenFromRequest(req);
    const session = resolveCustomerSessionByToken(db, token);
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    res.json({ session: toCustomerSessionProfile(session) });
  });

  router.patch('/customer-sessions/current', publicRateLimiter, (req, res) => {
    const token = getCustomerTokenFromRequest(req);
    const session = resolveCustomerSessionByToken(db, token);
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const parsed = UpdateCustomerSessionDetailsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid guest details', details: parsed.error.flatten() });
      return;
    }

    db.prepare(`
      UPDATE customer_sessions
      SET customer_name = ?, customer_phone = ?, language = ?
      WHERE id = ?
    `).run(
      parsed.data.customerName,
      parsed.data.customerPhone,
      parsed.data.language ?? session.language,
      session.id
    );

    const updated = resolveCustomerSessionByToken(db, token)!;
    res.json({ session: toCustomerSessionProfile(updated) });
  });

  router.get('/orders', (req, res) => {
    const token = getCustomerTokenFromRequest(req);
    const session = resolveCustomerSessionByToken(db, token);
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }
    res.json({ orders: listCustomerOrdersForSession(db, session.id) });
  });

  router.get('/orders/:id', (req, res) => {
    const token = getCustomerTokenFromRequest(req);
    const session = resolveCustomerSessionByToken(db, token);
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const orderId = String(req.params.id);
    const existingAny = db
      .prepare('SELECT id, customer_session_id FROM orders WHERE id = ? LIMIT 1')
      .get(orderId) as { id: string; customer_session_id: string | null } | undefined;

    if (!existingAny) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (existingAny.customer_session_id !== session.id) {
      res.status(403).json({ error: 'Forbidden: you can only view your own session orders' });
      return;
    }

    const orders = listCustomerOrdersForSession(db, session.id, orderId);
    res.json({ order: orders[0] });
  });

  router.post('/orders', publicRateLimiter, (req, res) => {
    const token = getCustomerTokenFromRequest(req);
    const session = resolveCustomerSessionByToken(db, token);
    if (!session) {
      res.status(401).json({ error: 'Valid customer table session required' });
      return;
    }

    const parsed = PlaceCustomerOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid order details', details: parsed.error.flatten() });
      return;
    }

    try {
      const result = createValidatedOrder(db, io, {
        tableId: session.table_id,
        customerSessionId: session.id,
        clientMutationId: parsed.data.clientMutationId,
        expectedMenuVersion: parsed.data.expectedMenuVersion,
        expectedItems: parsed.data.expectedItems,
        customerName: parsed.data.customerName,
        customerPhone: parsed.data.customerPhone,
        items: parsed.data.items,
      });

      res.status(result.duplicate ? 200 : 201).json({
        order: toCustomerOrderView(result.order),
        duplicate: result.duplicate,
      });
    } catch (err) {
      if (err instanceof OrderDomainError) {
        res.status(err.status).json({
          error: err.message,
          ...(err.conflict ? { conflict: err.conflict } : {}),
        });
        return;
      }
      throw err;
    }
  });

  return router;
}
