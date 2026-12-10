import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import type {
  AdminFeedbackDashboardSummary,
  CustomerFeedbackRecord,
  FoodItemRatingSummary,
  MenuItemFeedbackRecord,
  StaffRole,
} from '@rms/shared';
import { recordAuditLog } from './audit.service.js';
import { createAndEmitNotification } from './notification.service.js';
import { BusinessTimeError, getBusinessDayUtcRange } from '../utils/businessTime.js';

export class FeedbackDomainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function mapFeedbackRow(
  db: DatabaseSync,
  r: Record<string, unknown>
): CustomerFeedbackRecord {
  const reviewId = String(r.id);
  const itemRows = db
    .prepare(`
      SELECT mir.*, m.name_en, m.name_ne
      FROM menu_item_ratings mir
      JOIN menu_items m ON m.id = mir.menu_item_id
      WHERE mir.review_id = ?
      ORDER BY m.name_en ASC
    `)
    .all(reviewId) as Array<Record<string, unknown>>;

  const itemRatings: MenuItemFeedbackRecord[] = itemRows.map((ir) => ({
    id: String(ir.id),
    menuItemId: String(ir.menu_item_id),
    itemNameEn: String(ir.name_en),
    itemNameNe: String(ir.name_ne ?? ''),
    rating: Number(ir.rating),
    comment: String(ir.comment ?? ''),
  }));

  return {
    id: reviewId,
    orderId: String(r.order_id),
    orderNumber: String(r.order_number ?? ''),
    tableNumber: String(r.table_number ?? ''),
    customerName: String(r.customer_name ?? 'Guest'),
    overallRating: Number(r.overall_rating),
    tasteRating: Number(r.taste_rating),
    qualityRating: Number(r.quality_rating),
    presentationRating: Number(r.presentation_rating),
    serviceRating: Number(r.service_rating),
    ambienceRating: Number(r.ambience_rating),
    comment: String(r.comment ?? ''),
    status: (String(r.status ?? 'PUBLISHED') === 'HIDDEN' ? 'HIDDEN' : 'PUBLISHED'),
    itemRatings,
    createdAt: String(r.created_at),
  };
}

export function submitCustomerFeedback(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    orderId: string;
    customerSessionId: string;
    customerName: string;
    overallRating: number;
    tasteRating: number;
    qualityRating: number;
    presentationRating: number;
    serviceRating: number;
    ambienceRating: number;
    comment: string;
    itemRatings: Array<{ menuItemId: string; rating: number; comment: string }>;
  }
): CustomerFeedbackRecord {
  const reviewId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const orderRow = db
      .prepare('SELECT id, order_number, customer_session_id, customer_name, status FROM orders WHERE id = ? LIMIT 1')
      .get(input.orderId) as
      | {
          id: string;
          order_number: string;
          customer_session_id: string | null;
          customer_name: string;
          status: string;
        }
      | undefined;

    if (!orderRow) {
      throw new FeedbackDomainError(404, 'Order not found');
    }
    if (orderRow.customer_session_id !== input.customerSessionId) {
      throw new FeedbackDomainError(403, 'Forbidden: you can only submit feedback for your own order');
    }
    if (orderRow.status !== 'SERVED' && orderRow.status !== 'COMPLETED') {
      throw new FeedbackDomainError(
        400,
        `Feedback can only be submitted after your order is SERVED (current status: ${orderRow.status})`
      );
    }

    const existing = db
      .prepare('SELECT id FROM customer_reviews WHERE order_id = ? LIMIT 1')
      .get(input.orderId) as { id: string } | undefined;

    if (existing) {
      throw new FeedbackDomainError(409, 'Feedback has already been submitted for this order');
    }

    // Validate item ratings strictly belong to items inside this order
    const orderItemRows = db
      .prepare('SELECT DISTINCT menu_item_id FROM order_items WHERE order_id = ?')
      .all(input.orderId) as Array<{ menu_item_id: string }>;
    const allowedMenuIds = new Set(orderItemRows.map((x) => x.menu_item_id));

    const dedupItemRatings = new Map<string, { rating: number; comment: string }>();
    for (const ir of input.itemRatings) {
      if (!allowedMenuIds.has(ir.menuItemId)) {
        throw new FeedbackDomainError(
          400,
          'Food item rating rejected: item does not belong to this order'
        );
      }
      dedupItemRatings.set(ir.menuItemId, {
        rating: ir.rating,
        comment: ir.comment ?? '',
      });
    }

    db.prepare(`
      INSERT INTO customer_reviews (
        id, order_id, customer_session_id, customer_name,
        taste_rating, quality_rating, presentation_rating,
        service_rating, ambience_rating, overall_rating,
        comment, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PUBLISHED', ?, ?)
    `).run(
      reviewId,
      input.orderId,
      input.customerSessionId,
      input.customerName || orderRow.customer_name || 'Guest',
      input.tasteRating,
      input.qualityRating,
      input.presentationRating,
      input.serviceRating,
      input.ambienceRating,
      input.overallRating,
      input.comment.trim(),
      now,
      now
    );

    const insertItemRating = db.prepare(`
      INSERT INTO menu_item_ratings (id, review_id, menu_item_id, rating, comment)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const [menuItemId, val] of dedupItemRatings.entries()) {
      insertItemRating.run(crypto.randomUUID(), reviewId, menuItemId, val.rating, val.comment);
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const row = db
    .prepare(`
      SELECT cr.*, o.order_number, t.table_number
      FROM customer_reviews cr
      JOIN orders o ON o.id = cr.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      WHERE cr.id = ?
      LIMIT 1
    `)
    .get(reviewId) as Record<string, unknown>;

  const record = mapFeedbackRow(db, row);

  recordAuditLog(db, {
    actorStaffId: null,
    actorRole: null,
    action: 'FEEDBACK_SUBMITTED',
    entityType: 'customer_review',
    entityId: reviewId,
    details: {
      orderId: input.orderId,
      orderNumber: record.orderNumber,
      overallRating: record.overallRating,
    },
  });

  // Notify Owner/Admin privately without exposing session tokens or phone numbers
  io.to('role:OWNER').to('role:ADMIN').emit('feedback:submitted', record);
  createAndEmitNotification(db, io, {
    targetRole: 'ADMIN',
    type: 'FEEDBACK_SUBMITTED',
    titleEn: `New Customer Feedback (${record.overallRating}/5★)`,
    titleNe: `नयाँ ग्राहक प्रतिक्रिया (${record.overallRating}/5★)`,
    messageEn: `Table ${record.tableNumber} (${record.orderNumber}): ${record.comment || 'Submitted star ratings.'}`,
    messageNe: `टेबल ${record.tableNumber} (${record.orderNumber}) बाट प्रतिक्रिया प्राप्त भयो।`,
    payload: {
      reviewId: record.id,
      orderId: record.orderId,
      overallRating: record.overallRating,
    },
    entityType: 'customer_review',
    entityId: record.id,
    dedupKey: `fb_sub:${record.id}:ADMIN`,
  });
  return record;
}

export function listCustomerFeedbackForSession(
  db: DatabaseSync,
  customerSessionId: string
): CustomerFeedbackRecord[] {
  const rows = db
    .prepare(`
      SELECT cr.*, o.order_number, t.table_number
      FROM customer_reviews cr
      JOIN orders o ON o.id = cr.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      WHERE cr.customer_session_id = ?
      ORDER BY cr.created_at DESC
    `)
    .all(customerSessionId) as Array<Record<string, unknown>>;

  return rows.map((r) => mapFeedbackRow(db, r));
}

function roundAvg(sum: number, count: number): number | null {
  if (count === 0) return null;
  return Math.round((sum / count) * 10) / 10;
}

export function getAdminFeedbackDashboard(
  db: DatabaseSync,
  filters: {
    fromDate?: string;
    toDate?: string;
    rating?: number;
    menuItemId?: string;
    status?: 'PUBLISHED' | 'HIDDEN';
  } = {}
): AdminFeedbackDashboardSummary {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.fromDate) {
    try {
      const range = getBusinessDayUtcRange(filters.fromDate);
      clauses.push('cr.created_at >= ?');
      params.push(range.startUtcIso);
    } catch (err) {
      if (err instanceof BusinessTimeError) {
        throw new FeedbackDomainError(400, err.message);
      }
      throw err;
    }
  }
  if (filters.toDate) {
    try {
      const range = getBusinessDayUtcRange(filters.toDate);
      clauses.push('cr.created_at < ?');
      params.push(range.endUtcIso);
    } catch (err) {
      if (err instanceof BusinessTimeError) {
        throw new FeedbackDomainError(400, err.message);
      }
      throw err;
    }
  }
  if (filters.rating !== undefined && filters.rating >= 1 && filters.rating <= 5) {
    clauses.push('cr.overall_rating = ?');
    params.push(filters.rating);
  }
  if (filters.status) {
    clauses.push('cr.status = ?');
    params.push(filters.status);
  }
  if (filters.menuItemId) {
    clauses.push(
      'EXISTS (SELECT 1 FROM menu_item_ratings mir WHERE mir.review_id = cr.id AND mir.menu_item_id = ?)'
    );
    params.push(filters.menuItemId);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT cr.*, o.order_number, t.table_number
      FROM customer_reviews cr
      JOIN orders o ON o.id = cr.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      ${whereSql}
      ORDER BY cr.created_at DESC
    `)
    .all(...params) as Array<Record<string, unknown>>;

  const reviews = rows.map((r) => mapFeedbackRow(db, r));

  // Aggregate published reviews matching filter (or all matching if explicitly filtered to HIDDEN)
  const metricReviews =
    filters.status === 'HIDDEN'
      ? reviews
      : reviews.filter((r) => r.status === 'PUBLISHED');

  const count = metricReviews.length;
  const sums = metricReviews.reduce(
    (acc, r) => ({
      overall: acc.overall + r.overallRating,
      taste: acc.taste + r.tasteRating,
      quality: acc.quality + r.qualityRating,
      presentation: acc.presentation + r.presentationRating,
      service: acc.service + r.serviceRating,
      ambience: acc.ambience + r.ambienceRating,
    }),
    { overall: 0, taste: 0, quality: 0, presentation: 0, service: 0, ambience: 0 }
  );

  // Per-item summaries
  const itemAggMap = new Map<
    string,
    { menuItemId: string; itemNameEn: string; itemNameNe: string; sum: number; count: number }
  >();
  for (const rev of metricReviews) {
    for (const ir of rev.itemRatings) {
      const existing = itemAggMap.get(ir.menuItemId);
      if (existing) {
        existing.sum += ir.rating;
        existing.count += 1;
      } else {
        itemAggMap.set(ir.menuItemId, {
          menuItemId: ir.menuItemId,
          itemNameEn: ir.itemNameEn,
          itemNameNe: ir.itemNameNe,
          sum: ir.rating,
          count: 1,
        });
      }
    }
  }

  const itemSummaries: FoodItemRatingSummary[] = Array.from(itemAggMap.values())
    .map((x) => ({
      menuItemId: x.menuItemId,
      itemNameEn: x.itemNameEn,
      itemNameNe: x.itemNameNe,
      averageRating: Math.round((x.sum / x.count) * 10) / 10,
      reviewCount: x.count,
    }))
    .sort((a, b) => b.averageRating - a.averageRating || b.reviewCount - a.reviewCount);

  return {
    totalReviews: count,
    averageOverall: roundAvg(sums.overall, count),
    averageTaste: roundAvg(sums.taste, count),
    averageQuality: roundAvg(sums.quality, count),
    averagePresentation: roundAvg(sums.presentation, count),
    averageService: roundAvg(sums.service, count),
    averageAmbience: roundAvg(sums.ambience, count),
    itemSummaries,
    reviews,
  };
}

export function updateFeedbackStatus(
  db: DatabaseSync,
  input: {
    reviewId: string;
    status: 'PUBLISHED' | 'HIDDEN';
    staffId: string;
    staffRole: StaffRole;
  }
): CustomerFeedbackRecord {
  const existing = db
    .prepare('SELECT id FROM customer_reviews WHERE id = ? LIMIT 1')
    .get(input.reviewId) as { id: string } | undefined;

  if (!existing) {
    throw new FeedbackDomainError(404, 'Review not found');
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE customer_reviews SET status = ?, updated_at = ? WHERE id = ?').run(
    input.status,
    now,
    input.reviewId
  );

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'FEEDBACK_STATUS_UPDATED',
    entityType: 'customer_review',
    entityId: input.reviewId,
    details: { status: input.status },
  });

  const row = db
    .prepare(`
      SELECT cr.*, o.order_number, t.table_number
      FROM customer_reviews cr
      JOIN orders o ON o.id = cr.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      WHERE cr.id = ?
      LIMIT 1
    `)
    .get(input.reviewId) as Record<string, unknown>;

  return mapFeedbackRow(db, row);
}
