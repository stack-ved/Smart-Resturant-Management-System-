import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  calculateBillTotals,
  fromMinorUnits,
  roundMoney,
  toMinorUnits,
  type BillSummary,
  type CustomerOrderItem,
  type FinancialAdjustmentRecord,
  type OrderChangeRequestHistoryEntry,
  type OrderChangeRequestRecord,
  type OrderChangeRequestSnapshot,
  type OrderChangeRequestStatus,
  type OrderChangeRequestType,
  type OrderItemAddonSnapshot,
  type OrderStatus,
  type SpiceLevel,
  type StaffRole,
} from '@rms/shared';
import { getRestaurantSettings } from '../routes/settings.routes.js';
import { recordAuditLog } from './audit.service.js';
import { getBillById, sanitizeBillForCustomer } from './billing.service.js';
import { createAndEmitNotification } from './notification.service.js';
import { getCurrentBusinessDateCode } from '../utils/businessTime.js';
import {
  emitOrderUpdated,
  getStaffOrderById,
  type CreateOrderItemInput,
} from './order.service.js';
import { mapFinancialAdjustmentRow } from './reports.service.js';

export class OrderRequestDomainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface StoredProposedPayload extends OrderChangeRequestSnapshot {
  requestedItemsInput?: CreateOrderItemInput[];
}

function generateSequentialCode(
  db: DatabaseSync,
  table: 'order_requests' | 'financial_adjustments',
  col: string,
  prefix: string
): string {
  const datePart = getCurrentBusinessDateCode();
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE ${col} LIKE ?`)
    .get(`${prefix}-${datePart}-%`) as { cnt: number };
  const seq = Number(row.cnt ?? 0) + 1;
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${String(seq).padStart(3, '0')}-${suffix}`;
}

function validateAndPriceRequestedItems(
  db: DatabaseSync,
  items: CreateOrderItemInput[]
): {
  preparedItems: Array<{
    id: string;
    menuItemId: string;
    nameEn: string;
    nameNe: string;
    sizeName: string | null;
    spiceLevel: SpiceLevel | null;
    addons: OrderItemAddonSnapshot[];
    specialInstructions: string;
    quantity: number;
    unitPrice: number;
    addonsTotal: number;
    lineTotal: number;
  }>;
  subtotal: number;
} {
  const preparedItems: Array<{
    id: string;
    menuItemId: string;
    nameEn: string;
    nameNe: string;
    sizeName: string | null;
    spiceLevel: SpiceLevel | null;
    addons: OrderItemAddonSnapshot[];
    specialInstructions: string;
    quantity: number;
    unitPrice: number;
    addonsTotal: number;
    lineTotal: number;
  }> = [];

  let subtotal = 0;

  for (const line of items) {
    const itemRow = db
      .prepare(`
        SELECT m.*, c.is_active AS category_active
        FROM menu_items m
        JOIN food_categories c ON c.id = m.category_id
        WHERE m.id = ?
        LIMIT 1
      `)
      .get(line.menuItemId) as Record<string, unknown> | undefined;

    if (!itemRow || Number(itemRow.is_active) !== 1 || Number(itemRow.category_active) !== 1) {
      throw new OrderRequestDomainError(
        409,
        'One or more selected menu items are no longer available on the menu'
      );
    }

    if (Number(itemRow.is_available) !== 1) {
      throw new OrderRequestDomainError(
        409,
        `"${String(itemRow.name_en)}" is currently unavailable and cannot be added.`
      );
    }

    const itemSizes = db
      .prepare('SELECT * FROM menu_item_sizes WHERE menu_item_id = ?')
      .all(line.menuItemId) as Array<Record<string, unknown>>;

    let selectedSize: Record<string, unknown> | undefined;
    if (itemSizes.length > 0) {
      if (line.sizeId) {
        selectedSize = itemSizes.find((s) => String(s.id) === line.sizeId);
        if (!selectedSize) {
          throw new OrderRequestDomainError(
            400,
            `Invalid size selection for "${String(itemRow.name_en)}"`
          );
        }
      } else {
        selectedSize = itemSizes.find((s) => Number(s.is_default) === 1) ?? itemSizes[0];
      }
    } else if (line.sizeId) {
      throw new OrderRequestDomainError(
        400,
        `"${String(itemRow.name_en)}" does not support size selection`
      );
    }

    const spiceEnabled = Number(itemRow.spice_enabled ?? 1) === 1;
    let allowedSpices: string[] = [];
    try {
      allowedSpices = JSON.parse(String(itemRow.allowed_spice_levels ?? '[]'));
    } catch {
      allowedSpices = [];
    }

    if (line.spiceLevel && (!spiceEnabled || !allowedSpices.includes(line.spiceLevel))) {
      throw new OrderRequestDomainError(
        400,
        `Spice level "${line.spiceLevel}" is not valid for "${String(itemRow.name_en)}"`
      );
    }

    const uniqueAddonIds = Array.from(new Set(line.addonIds));
    const itemAddons = db
      .prepare('SELECT * FROM menu_item_addons WHERE menu_item_id = ?')
      .all(line.menuItemId) as Array<Record<string, unknown>>;

    const addonSnapshots: OrderItemAddonSnapshot[] = [];
    let addonsTotal = 0;

    for (const adId of uniqueAddonIds) {
      const found = itemAddons.find((a) => String(a.id) === adId);
      if (!found || Number(found.is_available) !== 1) {
        throw new OrderRequestDomainError(
          409,
          `Add-on selected for "${String(itemRow.name_en)}" is no longer available`
        );
      }
      const adPrice = roundMoney(Number(found.price));
      addonsTotal = roundMoney(addonsTotal + adPrice);
      addonSnapshots.push({
        id: String(found.id),
        groupNameEn: String(found.group_name_en ?? 'Add-ons'),
        nameEn: String(found.name_en),
        nameNe: String(found.name_ne ?? ''),
        price: adPrice,
      });
    }

    const basePrice = Number(itemRow.base_price);
    const sizeDelta = selectedSize ? Number(selectedSize.price_delta ?? 0) : 0;
    const unitPrice = roundMoney(Math.max(0, basePrice + sizeDelta));
    const lineTotal = roundMoney((unitPrice + addonsTotal) * line.quantity);
    subtotal = roundMoney(subtotal + lineTotal);

    preparedItems.push({
      id: crypto.randomUUID(),
      menuItemId: line.menuItemId,
      nameEn: String(itemRow.name_en),
      nameNe: String(itemRow.name_ne ?? ''),
      sizeName: selectedSize ? String(selectedSize.name_en) : null,
      spiceLevel: line.spiceLevel ?? null,
      addons: addonSnapshots,
      specialInstructions: line.specialInstructions,
      quantity: line.quantity,
      unitPrice,
      addonsTotal,
      lineTotal,
    });
  }

  return { preparedItems, subtotal };
}

function parseSnapshot(jsonStr: unknown): OrderChangeRequestSnapshot {
  try {
    const raw = JSON.parse(String(jsonStr ?? '{}')) as StoredProposedPayload;
    return {
      status: raw.status ?? 'NEW',
      subtotal: Number(raw.subtotal ?? 0),
      discountAmount: Number(raw.discountAmount ?? 0),
      serviceChargeAmount: Number(raw.serviceChargeAmount ?? 0),
      vatAmount: Number(raw.vatAmount ?? 0),
      totalAmount: Number(raw.totalAmount ?? 0),
      items: Array.isArray(raw.items) ? raw.items : [],
    };
  } catch {
    return {
      status: 'NEW',
      subtotal: 0,
      discountAmount: 0,
      serviceChargeAmount: 0,
      vatAmount: 0,
      totalAmount: 0,
      items: [],
    };
  }
}

function mapOrderRequestRow(db: DatabaseSync, r: Record<string, unknown>): OrderChangeRequestRecord {
  const id = String(r.id);

  const histRows = db
    .prepare('SELECT * FROM order_request_history WHERE request_id = ? ORDER BY created_at ASC')
    .all(id) as Array<Record<string, unknown>>;

  const history: OrderChangeRequestHistoryEntry[] = histRows.map((h) => ({
    id: String(h.id),
    requestId: String(h.request_id),
    orderId: String(h.order_id),
    action: String(h.action) as OrderChangeRequestHistoryEntry['action'],
    actorType: String(h.actor_type) as OrderChangeRequestHistoryEntry['actorType'],
    actorStaffId: h.actor_staff_id ? String(h.actor_staff_id) : null,
    actorName: String(h.actor_name),
    note: String(h.note ?? ''),
    createdAt: String(h.created_at),
  }));

  let financialAdjustment: FinancialAdjustmentRecord | null = null;
  if (r.financial_adjustment_id) {
    const adjRow = db
      .prepare(`
        SELECT fa.*, b.bill_number, o.order_number,
               cs.full_name AS created_by_staff_name,
               ss.full_name AS settled_by_staff_name
        FROM financial_adjustments fa
        LEFT JOIN bills b ON b.id = fa.bill_id
        LEFT JOIN orders o ON o.id = fa.order_id
        LEFT JOIN staff cs ON cs.id = fa.created_by_staff_id
        LEFT JOIN staff ss ON ss.id = fa.settled_by_staff_id
        WHERE fa.id = ?
        LIMIT 1
      `)
      .get(String(r.financial_adjustment_id)) as Record<string, unknown> | undefined;
    if (adjRow) {
      financialAdjustment = mapFinancialAdjustmentRow(adjRow);
    }
  }

  return {
    id,
    requestNumber: String(r.request_number ?? id.slice(0, 8).toUpperCase()),
    orderId: String(r.order_id),
    orderNumber: String(r.order_number ?? ''),
    tableId: String(r.table_id ?? ''),
    tableNumber: String(r.table_number ?? ''),
    customerSessionId: r.requested_by_customer_session_id
      ? String(r.requested_by_customer_session_id)
      : null,
    customerName: String(r.customer_name ?? 'Guest'),
    orderStatus: String(r.order_status ?? 'NEW') as OrderStatus,
    billId: r.active_bill_id ? String(r.active_bill_id) : null,
    billStatus: r.active_bill_status
      ? (String(r.active_bill_status) as OrderChangeRequestRecord['billStatus'])
      : null,
    requestType: String(r.request_type) as OrderChangeRequestType,
    reason: String(r.reason ?? ''),
    previousSnapshot: parseSnapshot(r.previous_snapshot_json),
    proposedSnapshot: parseSnapshot(r.proposed_snapshot_json),
    resultingSnapshot: r.resulting_snapshot_json
      ? parseSnapshot(r.resulting_snapshot_json)
      : null,
    status: String(r.status) as OrderChangeRequestStatus,
    reviewedByStaffId: r.reviewed_by_staff_id ? String(r.reviewed_by_staff_id) : null,
    reviewedByStaffName: r.reviewed_by_staff_name ? String(r.reviewed_by_staff_name) : null,
    reviewedByRole: r.reviewed_by_role ? (String(r.reviewed_by_role) as StaffRole) : null,
    reviewNote: String(r.review_note ?? ''),
    reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
    financialAdjustmentId: r.financial_adjustment_id ? String(r.financial_adjustment_id) : null,
    financialAdjustment,
    orderVersionAtRequest: Number(r.order_version_at_request ?? 1),
    version: Number(r.version ?? 1),
    history,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at ?? r.created_at),
  };
}

export function getOrderChangeRequestById(
  db: DatabaseSync,
  requestId: string
): OrderChangeRequestRecord | null {
  const row = db
    .prepare(`
      SELECT
        r.*,
        o.order_number,
        o.table_id,
        o.customer_name,
        o.status AS order_status,
        t.table_number,
        rs.full_name AS reviewed_by_staff_name,
        (
          SELECT b.id FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
          WHERE bo.order_id = o.id AND b.status != 'VOID'
          LIMIT 1
        ) AS active_bill_id,
        (
          SELECT b.status FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
          WHERE bo.order_id = o.id AND b.status != 'VOID'
          LIMIT 1
        ) AS active_bill_status
      FROM order_requests r
      JOIN orders o ON o.id = r.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN staff rs ON rs.id = r.reviewed_by_staff_id
      WHERE r.id = ?
      LIMIT 1
    `)
    .get(requestId) as Record<string, unknown> | undefined;

  return row ? mapOrderRequestRow(db, row) : null;
}

export function listOrderRequestsForStaff(
  db: DatabaseSync,
  status?: OrderChangeRequestStatus
): OrderChangeRequestRecord[] {
  const rows = (
    status
      ? db
          .prepare(`
            SELECT
              r.*,
              o.order_number,
              o.table_id,
              o.customer_name,
              o.status AS order_status,
              t.table_number,
              rs.full_name AS reviewed_by_staff_name,
              (
                SELECT b.id FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
                WHERE bo.order_id = o.id AND b.status != 'VOID'
                LIMIT 1
              ) AS active_bill_id,
              (
                SELECT b.status FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
                WHERE bo.order_id = o.id AND b.status != 'VOID'
                LIMIT 1
              ) AS active_bill_status
            FROM order_requests r
            JOIN orders o ON o.id = r.order_id
            JOIN restaurant_tables t ON t.id = o.table_id
            LEFT JOIN staff rs ON rs.id = r.reviewed_by_staff_id
            WHERE r.status = ?
            ORDER BY r.created_at DESC
            LIMIT 150
          `)
          .all(status)
      : db
          .prepare(`
            SELECT
              r.*,
              o.order_number,
              o.table_id,
              o.customer_name,
              o.status AS order_status,
              t.table_number,
              rs.full_name AS reviewed_by_staff_name,
              (
                SELECT b.id FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
                WHERE bo.order_id = o.id AND b.status != 'VOID'
                LIMIT 1
              ) AS active_bill_id,
              (
                SELECT b.status FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
                WHERE bo.order_id = o.id AND b.status != 'VOID'
                LIMIT 1
              ) AS active_bill_status
            FROM order_requests r
            JOIN orders o ON o.id = r.order_id
            JOIN restaurant_tables t ON t.id = o.table_id
            LEFT JOIN staff rs ON rs.id = r.reviewed_by_staff_id
            ORDER BY CASE WHEN r.status = 'PENDING' THEN 0 ELSE 1 END, r.created_at DESC
            LIMIT 150
          `)
          .all()
  ) as Array<Record<string, unknown>>;

  return rows.map((row) => mapOrderRequestRow(db, row));
}

export function listOrderRequestsForCustomerSession(
  db: DatabaseSync,
  customerSessionId: string
): OrderChangeRequestRecord[] {
  const rows = db
    .prepare(`
      SELECT
        r.*,
        o.order_number,
        o.table_id,
        o.customer_name,
        o.status AS order_status,
        t.table_number,
        rs.full_name AS reviewed_by_staff_name,
        (
          SELECT b.id FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
          WHERE bo.order_id = o.id AND b.status != 'VOID'
          LIMIT 1
        ) AS active_bill_id,
        (
          SELECT b.status FROM bill_orders bo JOIN bills b ON b.id = bo.bill_id
          WHERE bo.order_id = o.id AND b.status != 'VOID'
          LIMIT 1
        ) AS active_bill_status
      FROM order_requests r
      JOIN orders o ON o.id = r.order_id
      JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN staff rs ON rs.id = r.reviewed_by_staff_id
      WHERE o.customer_session_id = ?
      ORDER BY r.created_at DESC
      LIMIT 100
    `)
    .all(customerSessionId) as Array<Record<string, unknown>>;

  return rows.map((row) => mapOrderRequestRow(db, row));
}

const ELIGIBLE_ACTIVE_ORDER_STATUSES = new Set<OrderStatus>([
  'NEW',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'SERVED',
]);

export function createCustomerOrderChangeRequest(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    orderId: string;
    customerSessionId: string;
    requestType: OrderChangeRequestType;
    reason: string;
    items?: CreateOrderItemInput[];
    clientMutationId?: string;
  }
): { request: OrderChangeRequestRecord; duplicate: boolean } {
  if (input.clientMutationId) {
    const existingDup = db
      .prepare('SELECT id, requested_by_customer_session_id FROM order_requests WHERE client_mutation_id = ? LIMIT 1')
      .get(input.clientMutationId) as
      | { id: string; requested_by_customer_session_id: string | null }
      | undefined;

    if (existingDup) {
      if (existingDup.requested_by_customer_session_id !== input.customerSessionId) {
        throw new OrderRequestDomainError(403, 'Forbidden');
      }
      return {
        request: getOrderChangeRequestById(db, existingDup.id)!,
        duplicate: true,
      };
    }
  }

  const settings = getRestaurantSettings(db);
  if (!settings) {
    throw new OrderRequestDomainError(500, 'Restaurant settings missing');
  }

  const requestId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const order = getStaffOrderById(db, input.orderId);
    if (!order) {
      throw new OrderRequestDomainError(404, 'Order not found');
    }

    if (order.customerSessionId !== input.customerSessionId) {
      throw new OrderRequestDomainError(403, 'Forbidden: you can only request changes for your own order');
    }

    if (!ELIGIBLE_ACTIVE_ORDER_STATUSES.has(order.status)) {
      throw new OrderRequestDomainError(
        400,
        `Cannot request ${input.requestType.toLowerCase()} for an order with status ${order.status}`
      );
    }

    const pendingDup = db
      .prepare("SELECT id FROM order_requests WHERE order_id = ? AND status = 'PENDING' LIMIT 1")
      .get(input.orderId) as { id: string } | undefined;

    if (pendingDup) {
      throw new OrderRequestDomainError(
        409,
        'There is already a pending cancellation or modification request for this order'
      );
    }

    const previousSnapshot: OrderChangeRequestSnapshot = {
      status: order.status,
      subtotal: order.subtotal,
      discountAmount: order.discountAmount,
      serviceChargeAmount: order.serviceChargeAmount,
      vatAmount: order.vatAmount,
      totalAmount: order.totalAmount,
      items: order.items,
    };

    let proposedPayload: StoredProposedPayload;

    if (input.requestType === 'CANCEL') {
      proposedPayload = {
        status: 'CANCELLED',
        subtotal: 0,
        discountAmount: 0,
        serviceChargeAmount: 0,
        vatAmount: 0,
        totalAmount: 0,
        items: [],
      };
    } else {
      if (!input.items || input.items.length === 0) {
        throw new OrderRequestDomainError(400, 'Select at least one dish for modification');
      }
      const { preparedItems, subtotal } = validateAndPriceRequestedItems(db, input.items);
      const totals = calculateBillTotals({
        subtotal,
        vatPercent: settings.vatPercent,
        serviceChargeEnabled: settings.serviceChargeEnabled,
        serviceChargePercent: settings.serviceChargePercent,
      });

      const snapshotItems: CustomerOrderItem[] = preparedItems.map((pi) => ({
        id: pi.id,
        menuItemId: pi.menuItemId,
        itemNameEn: pi.nameEn,
        itemNameNe: pi.nameNe,
        sizeName: pi.sizeName,
        spiceLevel: pi.spiceLevel,
        addons: pi.addons,
        specialInstructions: pi.specialInstructions,
        quantity: pi.quantity,
        unitPrice: pi.unitPrice,
        addonsTotal: pi.addonsTotal,
        lineTotal: pi.lineTotal,
      }));

      proposedPayload = {
        status: order.status,
        subtotal: totals.subtotal,
        discountAmount: 0,
        serviceChargeAmount: totals.serviceChargeAmount,
        vatAmount: totals.vatAmount,
        totalAmount: totals.totalAmount,
        items: snapshotItems,
        requestedItemsInput: input.items,
      };
    }

    const requestNumber = generateSequentialCode(db, 'order_requests', 'request_number', 'REQ');

    db.prepare(`
      INSERT INTO order_requests (
        id, request_number, client_mutation_id, order_id, request_type,
        requested_by_customer_session_id, reason,
        previous_snapshot_json, proposed_snapshot_json, status,
        order_version_at_request, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, 1, ?, ?)
    `).run(
      requestId,
      requestNumber,
      input.clientMutationId ?? null,
      order.id,
      input.requestType,
      input.customerSessionId,
      input.reason.trim(),
      JSON.stringify(previousSnapshot),
      JSON.stringify(proposedPayload),
      order.version,
      now,
      now
    );

    db.prepare(`
      INSERT INTO order_request_history (
        id, request_id, order_id, action, actor_type, actor_name, note, snapshot_json, created_at
      ) VALUES (?, ?, ?, 'SUBMITTED', 'CUSTOMER', ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      requestId,
      order.id,
      order.customerName,
      input.reason.trim(),
      JSON.stringify(proposedPayload),
      now
    );

    db.prepare(`
      INSERT INTO order_activity_logs (
        id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
      ) VALUES (?, ?, 'CUSTOMER', ?, ?, 'ORDER_CHANGE_REQUESTED', ?, ?)
    `).run(
      crypto.randomUUID(),
      order.id,
      input.customerSessionId,
      order.customerName,
      JSON.stringify({
        requestId,
        requestNumber,
        requestType: input.requestType,
        reason: input.reason.trim(),
      }),
      now
    );

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const created = getOrderChangeRequestById(db, requestId)!;

  recordAuditLog(db, {
    actorStaffId: null,
    actorRole: null,
    action: 'ORDER_CHANGE_REQUEST_SUBMITTED',
    entityType: 'order_request',
    entityId: requestId,
    details: {
      requestNumber: created.requestNumber,
      orderId: created.orderId,
      orderNumber: created.orderNumber,
      requestType: created.requestType,
      reason: created.reason,
    },
  });

  // Notify Chef, Waiter, and Admin/Owner
  for (const role of ['CHEF', 'WAITER', 'ADMIN'] as const) {
    createAndEmitNotification(db, io, {
      targetRole: role,
      type: 'ORDER_CHANGE_REQUESTED',
      titleEn: `${created.requestType === 'CANCEL' ? 'Cancel' : 'Modify'} Request (${created.orderNumber})`,
      titleNe: `${created.requestType === 'CANCEL' ? 'अर्डर रद्द' : 'अर्डर परिमार्जन'} अनुरोध (${created.orderNumber})`,
      messageEn: `Table ${created.tableNumber} (${created.customerName}): ${created.reason}`,
      messageNe: `टेबल ${created.tableNumber} (${created.customerName}): ${created.reason}`,
      payload: {
        requestId: created.id,
        requestNumber: created.requestNumber,
        orderId: created.orderId,
        orderNumber: created.orderNumber,
        requestType: created.requestType,
        tableNumber: created.tableNumber,
      },
      entityType: 'order_request',
      entityId: created.id,
      dedupKey: `order_req_sub:${created.id}:${role}`,
    });
  }

  io.to('role:OWNER')
    .to('role:ADMIN')
    .to('role:CHEF')
    .to('role:WAITER')
    .emit('order-request:updated', created);
  io.to(`customer:${input.customerSessionId}`).emit('order-request:updated', created);

  return { request: created, duplicate: false };
}

function recalculateBillFromActiveOrdersInTx(
  db: DatabaseSync,
  billId: string,
  now: string
): {
  previousTotal: number;
  newTotal: number;
  remainingActiveOrderCount: number;
} {
  const billRow = db
    .prepare('SELECT * FROM bills WHERE id = ? LIMIT 1')
    .get(billId) as Record<string, unknown>;

  const previousTotal = Number(billRow.total_amount ?? 0);

  const activeOrderRows = db
    .prepare(`
      SELECT o.id, COALESCE(SUM(oi.line_total), 0) AS item_sum
      FROM bill_orders bo
      JOIN orders o ON o.id = bo.order_id
      LEFT JOIN order_items oi ON oi.order_id = o.id
      WHERE bo.bill_id = ? AND o.status NOT IN ('CANCELLED', 'REJECTED')
      GROUP BY o.id
    `)
    .all(billId) as Array<{ id: string; item_sum: number }>;

  if (activeOrderRows.length === 0) {
    return {
      previousTotal,
      newTotal: 0,
      remainingActiveOrderCount: 0,
    };
  }

  const newSubtotalMinor = activeOrderRows.reduce(
    (sum, r) => sum + toMinorUnits(Number(r.item_sum ?? 0)),
    0
  );

  // Recompute existing discounts deterministically against new subtotal
  const discountRows = db
    .prepare('SELECT * FROM discounts WHERE bill_id = ? ORDER BY created_at ASC')
    .all(billId) as Array<Record<string, unknown>>;

  let remainingEligibleMinor = newSubtotalMinor;
  let totalDiscountMinor = 0;

  for (const d of discountRows) {
    let deducted = 0;
    if (String(d.discount_type) === 'PERCENTAGE') {
      deducted = Math.min(
        remainingEligibleMinor,
        Math.round((newSubtotalMinor * Number(d.value ?? 0)) / 100)
      );
    } else {
      deducted = Math.min(remainingEligibleMinor, toMinorUnits(Number(d.value ?? 0)));
    }
    remainingEligibleMinor = Math.max(0, remainingEligibleMinor - deducted);
    totalDiscountMinor += deducted;
    db.prepare('UPDATE discounts SET amount_deducted = ? WHERE id = ?').run(
      fromMinorUnits(deducted),
      String(d.id)
    );
  }

  const vatPercent = Number(billRow.vat_percent ?? 0);
  const scPercent = Number(billRow.service_charge_percent ?? 0);
  const recalculated = calculateBillTotals({
    subtotal: fromMinorUnits(newSubtotalMinor),
    discountType: totalDiscountMinor > 0 ? 'FIXED' : null,
    discountValue: fromMinorUnits(totalDiscountMinor),
    vatPercent,
    serviceChargeEnabled: scPercent > 0,
    serviceChargePercent: scPercent,
  });

  db.prepare(`
    UPDATE bills
    SET subtotal = ?,
        discount_amount = ?,
        service_charge_amount = ?,
        vat_amount = ?,
        total_amount = ?,
        version = version + 1,
        updated_at = ?
    WHERE id = ?
  `).run(
    recalculated.subtotal,
    recalculated.discountAmount,
    recalculated.serviceChargeAmount,
    recalculated.vatAmount,
    recalculated.totalAmount,
    now,
    billId
  );

  return {
    previousTotal,
    newTotal: recalculated.totalAmount,
    remainingActiveOrderCount: activeOrderRows.length,
  };
}

export function decideOrderChangeRequest(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    requestId: string;
    decision: 'APPROVE' | 'REJECT';
    decisionNote: string;
    expectedVersion?: number;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): {
  request: OrderChangeRequestRecord;
  updatedBill: BillSummary | null;
} {
  if (input.decision === 'REJECT' && input.decisionNote.trim().length < 3) {
    throw new OrderRequestDomainError(400, 'Rejection reason is required (min 3 characters)');
  }

  const settings = getRestaurantSettings(db);
  if (!settings) {
    throw new OrderRequestDomainError(500, 'Restaurant settings missing');
  }

  const now = new Date().toISOString();
  let affectedOrderId = '';
  let affectedBillId: string | null = null;
  let customerSessionId: string | null = null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const reqRow = db
      .prepare('SELECT * FROM order_requests WHERE id = ? LIMIT 1')
      .get(input.requestId) as Record<string, unknown> | undefined;

    if (!reqRow) {
      throw new OrderRequestDomainError(404, 'Order request not found');
    }

    const currentVersion = Number(reqRow.version ?? 1);
    if (input.expectedVersion !== undefined && currentVersion !== input.expectedVersion) {
      throw new OrderRequestDomainError(
        409,
        'This request was updated concurrently. Please refresh and try again.'
      );
    }

    if (reqRow.status !== 'PENDING') {
      throw new OrderRequestDomainError(
        409,
        `Request has already been ${String(reqRow.status).toLowerCase()}`
      );
    }

    affectedOrderId = String(reqRow.order_id);
    customerSessionId = reqRow.requested_by_customer_session_id
      ? String(reqRow.requested_by_customer_session_id)
      : null;

    const order = getStaffOrderById(db, affectedOrderId);
    if (!order) {
      throw new OrderRequestDomainError(404, 'Associated order not found');
    }

    if (input.decision === 'REJECT') {
      const upd = db
        .prepare(`
          UPDATE order_requests
          SET status = 'REJECTED',
              reviewed_by_staff_id = ?,
              reviewed_by_role = ?,
              review_note = ?,
              reviewed_at = ?,
              version = version + 1,
              updated_at = ?
          WHERE id = ? AND version = ? AND status = 'PENDING'
        `)
        .run(
          input.staffId,
          input.staffRole,
          input.decisionNote.trim(),
          now,
          now,
          input.requestId,
          currentVersion
        );

      if (upd.changes === 0) {
        throw new OrderRequestDomainError(409, 'Concurrent decision detected. Please refresh.');
      }

      db.prepare(`
        INSERT INTO order_request_history (
          id, request_id, order_id, action, actor_type, actor_staff_id, actor_name, note, snapshot_json, created_at
        ) VALUES (?, ?, ?, 'REJECTED', 'STAFF', ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        input.requestId,
        order.id,
        input.staffId,
        input.staffName,
        input.decisionNote.trim(),
        String(reqRow.previous_snapshot_json),
        now
      );

      db.prepare(`
        INSERT INTO order_activity_logs (
          id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
        ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_CHANGE_REQUEST_REJECTED', ?, ?)
      `).run(
        crypto.randomUUID(),
        order.id,
        input.staffId,
        input.staffName,
        JSON.stringify({
          requestId: input.requestId,
          requestNumber: String(reqRow.request_number ?? ''),
          decisionNote: input.decisionNote.trim(),
        }),
        now
      );

      db.exec('COMMIT;');
    } else {
      // APPROVE FLOW WITH STRICT FINANCIAL & CONCURRENCY GUARDRAILS
      if (!ELIGIBLE_ACTIVE_ORDER_STATUSES.has(order.status)) {
        throw new OrderRequestDomainError(
          409,
          `Order is already ${order.status.toLowerCase()} and cannot execute this request`
        );
      }

      // Inspect active linked bill & payment state
      const activeBillRow = db
        .prepare(`
          SELECT b.*
          FROM bill_orders bo
          JOIN bills b ON b.id = bo.bill_id
          WHERE bo.order_id = ? AND b.status != 'VOID'
          LIMIT 1
        `)
        .get(order.id) as Record<string, unknown> | undefined;

      let verifiedPaidMinor = 0;

      if (activeBillRow) {
        affectedBillId = String(activeBillRow.id);

        const verifyingPayment = db
          .prepare(
            "SELECT id FROM payments WHERE bill_id = ? AND status = 'SUBMITTED_FOR_VERIFICATION' LIMIT 1"
          )
          .get(affectedBillId) as { id: string } | undefined;

        if (verifyingPayment) {
          throw new OrderRequestDomainError(
            409,
            `Cannot approve order change while an online payment for Bill ${String(activeBillRow.bill_number)} is awaiting verification. Please verify or reject that payment first.`
          );
        }

        const verifiedRow = db
          .prepare(
            "SELECT COALESCE(SUM(amount), 0) AS paid_sum FROM payments WHERE bill_id = ? AND status = 'VERIFIED'"
          )
          .get(affectedBillId) as { paid_sum: number };

        verifiedPaidMinor = toMinorUnits(Number(verifiedRow.paid_sum ?? 0));

        if (
          verifiedPaidMinor > 0 &&
          input.staffRole !== 'OWNER' &&
          input.staffRole !== 'ADMIN'
        ) {
          throw new OrderRequestDomainError(
            403,
            'Owner or Admin approval is required to cancel or modify an order that already has verified payments.'
          );
        }
      }

      let resultingSnapshot: OrderChangeRequestSnapshot;
      let financialAdjustmentId: string | null = null;

      if (String(reqRow.request_type) === 'CANCEL') {
        const cancelNote = `Cancelled via approved customer request: ${String(reqRow.reason)}`;
        db.prepare(`
          UPDATE orders
          SET status = 'CANCELLED',
              rejection_reason = ?,
              version = version + 1,
              updated_at = ?
          WHERE id = ?
        `).run(cancelNote, now, order.id);

        resultingSnapshot = {
          status: 'CANCELLED',
          subtotal: 0,
          discountAmount: 0,
          serviceChargeAmount: 0,
          vatAmount: 0,
          totalAmount: 0,
          items: order.items,
        };

        if (activeBillRow && affectedBillId) {
          const oldBillTotal = Number(activeBillRow.total_amount ?? 0);
          const recalc = recalculateBillFromActiveOrdersInTx(db, affectedBillId, now);

          if (verifiedPaidMinor === 0) {
            if (recalc.remainingActiveOrderCount === 0) {
              db.prepare(
                "UPDATE bills SET status = 'VOID', version = version + 1, updated_at = ? WHERE id = ?"
              ).run(now, affectedBillId);

              db.prepare(`
                UPDATE payments
                SET status = 'FAILED',
                    verification_note = 'Voided due to approved order cancellation',
                    updated_at = ?
                WHERE bill_id = ? AND status = 'PENDING'
              `).run(now, affectedBillId);

              financialAdjustmentId = crypto.randomUUID();
              db.prepare(`
                INSERT INTO financial_adjustments (
                  id, adjustment_number, bill_id, order_id, request_id,
                  adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                  status, note, created_by_staff_id, settled_by_staff_id, created_at, settled_at
                ) VALUES (?, ?, ?, ?, ?, 'BILL_VOIDED', ?, ?, 0, 0, 'SETTLED', ?, ?, ?, ?, ?)
              `).run(
                financialAdjustmentId,
                generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
                affectedBillId,
                order.id,
                input.requestId,
                oldBillTotal,
                oldBillTotal,
                'Unpaid bill cleanly voided after approved order cancellation',
                input.staffId,
                input.staffId,
                now,
                now
              );
            } else {
              financialAdjustmentId = crypto.randomUUID();
              db.prepare(`
                INSERT INTO financial_adjustments (
                  id, adjustment_number, bill_id, order_id, request_id,
                  adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                  status, note, created_by_staff_id, settled_by_staff_id, created_at, settled_at
                ) VALUES (?, ?, ?, ?, ?, 'BILL_RECALCULATED', ?, ?, ?, 0, 'SETTLED', ?, ?, ?, ?, ?)
              `).run(
                financialAdjustmentId,
                generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
                affectedBillId,
                order.id,
                input.requestId,
                roundMoney(Math.abs(oldBillTotal - recalc.newTotal)),
                oldBillTotal,
                recalc.newTotal,
                'Combined table bill recalculated after order cancellation',
                input.staffId,
                input.staffId,
                now,
                now
              );
            }
          } else {
            // Verified payments exist: NEVER delete or mutate payment/receipt history!
            const newTotalMinor = toMinorUnits(recalc.newTotal);
            const refundMinor = Math.max(0, verifiedPaidMinor - newTotalMinor);

            if (recalc.remainingActiveOrderCount > 0) {
              const nextBillStatus =
                verifiedPaidMinor >= newTotalMinor ? 'PAID' : 'PARTIALLY_PAID';
              db.prepare('UPDATE bills SET status = ?, updated_at = ? WHERE id = ?').run(
                nextBillStatus,
                now,
                affectedBillId
              );
            }

            if (refundMinor > 0) {
              financialAdjustmentId = crypto.randomUUID();
              db.prepare(`
                INSERT INTO financial_adjustments (
                  id, adjustment_number, bill_id, order_id, request_id,
                  adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                  status, note, created_by_staff_id, created_at
                ) VALUES (?, ?, ?, ?, ?, 'REFUND_PENDING', ?, ?, ?, ?, 'PENDING', ?, ?, ?)
              `).run(
                financialAdjustmentId,
                generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
                affectedBillId,
                order.id,
                input.requestId,
                fromMinorUnits(refundMinor),
                oldBillTotal,
                recalc.newTotal,
                fromMinorUnits(verifiedPaidMinor),
                `Approved cancellation after verified payment (${String(activeBillRow.bill_number)}); manual refund settlement pending`,
                input.staffId,
                now
              );
            }
          }
        }
      } else {
        // MODIFY REQUEST APPROVAL
        let parsedProposed: StoredProposedPayload;
        try {
          parsedProposed = JSON.parse(String(reqRow.proposed_snapshot_json)) as StoredProposedPayload;
        } catch {
          throw new OrderRequestDomainError(400, 'Corrupt proposed order modification snapshot');
        }

        const itemInputs = parsedProposed.requestedItemsInput;
        if (!itemInputs || itemInputs.length === 0) {
          throw new OrderRequestDomainError(400, 'Modification request has no valid item selections');
        }

        const { preparedItems, subtotal } = validateAndPriceRequestedItems(db, itemInputs);
        const orderTotals = calculateBillTotals({
          subtotal,
          vatPercent: settings.vatPercent,
          serviceChargeEnabled: settings.serviceChargeEnabled,
          serviceChargePercent: settings.serviceChargePercent,
        });

        // Replace order items while keeping order ID, number, and request history intact
        db.prepare('DELETE FROM order_items WHERE order_id = ?').run(order.id);
        const insertItem = db.prepare(`
          INSERT INTO order_items (
            id, order_id, menu_item_id, item_name_snapshot_en, item_name_snapshot_ne,
            size_name_snapshot, spice_level, addons_json, special_instructions,
            quantity, unit_price, addons_total, line_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const snapshotItems: CustomerOrderItem[] = [];
        for (const pi of preparedItems) {
          insertItem.run(
            pi.id,
            order.id,
            pi.menuItemId,
            pi.nameEn,
            pi.nameNe,
            pi.sizeName,
            pi.spiceLevel,
            JSON.stringify(pi.addons),
            pi.specialInstructions,
            pi.quantity,
            pi.unitPrice,
            pi.addonsTotal,
            pi.lineTotal
          );
          snapshotItems.push({
            id: pi.id,
            menuItemId: pi.menuItemId,
            itemNameEn: pi.nameEn,
            itemNameNe: pi.nameNe,
            sizeName: pi.sizeName,
            spiceLevel: pi.spiceLevel,
            addons: pi.addons,
            specialInstructions: pi.specialInstructions,
            quantity: pi.quantity,
            unitPrice: pi.unitPrice,
            addonsTotal: pi.addonsTotal,
            lineTotal: pi.lineTotal,
          });
        }

        db.prepare(`
          UPDATE orders
          SET subtotal = ?,
              vat_amount = ?,
              service_charge_amount = ?,
              total_amount = ?,
              version = version + 1,
              updated_at = ?
          WHERE id = ?
        `).run(
          orderTotals.subtotal,
          orderTotals.vatAmount,
          orderTotals.serviceChargeAmount,
          orderTotals.totalAmount,
          now,
          order.id
        );

        resultingSnapshot = {
          status: order.status,
          subtotal: orderTotals.subtotal,
          discountAmount: 0,
          serviceChargeAmount: orderTotals.serviceChargeAmount,
          vatAmount: orderTotals.vatAmount,
          totalAmount: orderTotals.totalAmount,
          items: snapshotItems,
        };

        if (activeBillRow && affectedBillId) {
          const oldBillTotal = Number(activeBillRow.total_amount ?? 0);
          const recalc = recalculateBillFromActiveOrdersInTx(db, affectedBillId, now);
          const newTotalMinor = toMinorUnits(recalc.newTotal);

          if (verifiedPaidMinor === 0) {
            financialAdjustmentId = crypto.randomUUID();
            db.prepare(`
              INSERT INTO financial_adjustments (
                id, adjustment_number, bill_id, order_id, request_id,
                adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                status, note, created_by_staff_id, settled_by_staff_id, created_at, settled_at
              ) VALUES (?, ?, ?, ?, ?, 'BILL_RECALCULATED', ?, ?, ?, 0, 'SETTLED', ?, ?, ?, ?, ?)
            `).run(
              financialAdjustmentId,
              generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
              affectedBillId,
              order.id,
              input.requestId,
              roundMoney(Math.abs(oldBillTotal - recalc.newTotal)),
              oldBillTotal,
              recalc.newTotal,
              'Unpaid bill recalculated after approved order modification',
              input.staffId,
              input.staffId,
              now,
              now
            );
          } else if (newTotalMinor > verifiedPaidMinor) {
            // Bill increased beyond what was already verified -> PARTIALLY_PAID + additional due
            db.prepare("UPDATE bills SET status = 'PARTIALLY_PAID', updated_at = ? WHERE id = ?").run(
              now,
              affectedBillId
            );
            financialAdjustmentId = crypto.randomUUID();
            db.prepare(`
              INSERT INTO financial_adjustments (
                id, adjustment_number, bill_id, order_id, request_id,
                adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                status, note, created_by_staff_id, created_at
              ) VALUES (?, ?, ?, ?, ?, 'ADDITIONAL_PAYMENT_DUE', ?, ?, ?, ?, 'PENDING', ?, ?, ?)
            `).run(
              financialAdjustmentId,
              generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
              affectedBillId,
              order.id,
              input.requestId,
              fromMinorUnits(newTotalMinor - verifiedPaidMinor),
              oldBillTotal,
              recalc.newTotal,
              fromMinorUnits(verifiedPaidMinor),
              `Order modification increased bill total; additional payment of Rs. ${fromMinorUnits(newTotalMinor - verifiedPaidMinor).toFixed(2)} due`,
              input.staffId,
              now
            );
          } else if (newTotalMinor < verifiedPaidMinor) {
            financialAdjustmentId = crypto.randomUUID();
            db.prepare(`
              INSERT INTO financial_adjustments (
                id, adjustment_number, bill_id, order_id, request_id,
                adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                status, note, created_by_staff_id, created_at
              ) VALUES (?, ?, ?, ?, ?, 'REFUND_PENDING', ?, ?, ?, ?, 'PENDING', ?, ?, ?)
            `).run(
              financialAdjustmentId,
              generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
              affectedBillId,
              order.id,
              input.requestId,
              fromMinorUnits(verifiedPaidMinor - newTotalMinor),
              oldBillTotal,
              recalc.newTotal,
              fromMinorUnits(verifiedPaidMinor),
              `Order modification reduced bill below verified payment; refund pending settlement`,
              input.staffId,
              now
            );
          } else {
            financialAdjustmentId = crypto.randomUUID();
            db.prepare(`
              INSERT INTO financial_adjustments (
                id, adjustment_number, bill_id, order_id, request_id,
                adjustment_type, amount, previous_total, new_total, verified_paid_amount,
                status, note, created_by_staff_id, settled_by_staff_id, created_at, settled_at
              ) VALUES (?, ?, ?, ?, ?, 'BILL_RECALCULATED', 0, ?, ?, ?, 'SETTLED', ?, ?, ?, ?, ?)
            `).run(
              financialAdjustmentId,
              generateSequentialCode(db, 'financial_adjustments', 'adjustment_number', 'ADJ'),
              affectedBillId,
              order.id,
              input.requestId,
              oldBillTotal,
              recalc.newTotal,
              fromMinorUnits(verifiedPaidMinor),
              'Order modification recalculated with unchanged total',
              input.staffId,
              input.staffId,
              now,
              now
            );
          }
        }
      }

      const upd = db
        .prepare(`
          UPDATE order_requests
          SET status = 'APPROVED',
              reviewed_by_staff_id = ?,
              reviewed_by_role = ?,
              review_note = ?,
              reviewed_at = ?,
              resulting_snapshot_json = ?,
              financial_adjustment_id = ?,
              version = version + 1,
              updated_at = ?
          WHERE id = ? AND version = ? AND status = 'PENDING'
        `)
        .run(
          input.staffId,
          input.staffRole,
          input.decisionNote.trim() || 'Approved',
          now,
          JSON.stringify(resultingSnapshot),
          financialAdjustmentId,
          now,
          input.requestId,
          currentVersion
        );

      if (upd.changes === 0) {
        throw new OrderRequestDomainError(409, 'Concurrent decision detected. Please refresh.');
      }

      db.prepare(`
        INSERT INTO order_request_history (
          id, request_id, order_id, action, actor_type, actor_staff_id, actor_name, note, snapshot_json, created_at
        ) VALUES (?, ?, ?, 'APPROVED', 'STAFF', ?, ?, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        input.requestId,
        order.id,
        input.staffId,
        input.staffName,
        input.decisionNote.trim() || 'Approved',
        JSON.stringify(resultingSnapshot),
        now
      );

      db.prepare(`
        INSERT INTO order_activity_logs (
          id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
        ) VALUES (?, ?, 'STAFF', ?, ?, 'ORDER_CHANGE_REQUEST_APPROVED', ?, ?)
      `).run(
        crypto.randomUUID(),
        order.id,
        input.staffId,
        input.staffName,
        JSON.stringify({
          requestId: input.requestId,
          requestNumber: String(reqRow.request_number ?? ''),
          requestType: String(reqRow.request_type),
          financialAdjustmentId,
        }),
        now
      );

      db.exec('COMMIT;');
    }
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updatedRequest = getOrderChangeRequestById(db, input.requestId)!;
  const updatedOrder = getStaffOrderById(db, affectedOrderId)!;
  const updatedBill = affectedBillId ? getBillById(db, affectedBillId) : null;

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action:
      input.decision === 'APPROVE'
        ? 'ORDER_CHANGE_REQUEST_APPROVED'
        : 'ORDER_CHANGE_REQUEST_REJECTED',
    entityType: 'order_request',
    entityId: updatedRequest.id,
    details: {
      requestNumber: updatedRequest.requestNumber,
      orderNumber: updatedRequest.orderNumber,
      requestType: updatedRequest.requestType,
      reviewNote: updatedRequest.reviewNote,
      financialAdjustmentId: updatedRequest.financialAdjustmentId,
    },
  });

  if (input.decision === 'APPROVE') {
    emitOrderUpdated(io, updatedOrder);
    if (updatedBill) {
      io.to('role:OWNER').to('role:ADMIN').emit('bill:updated', updatedBill);
      if (customerSessionId) {
        io.to(`customer:${customerSessionId}`).emit(
          'bill:updated',
          sanitizeBillForCustomer(updatedBill, customerSessionId)
        );
      }
    }
  }

  if (customerSessionId) {
    const approved = input.decision === 'APPROVE';
    createAndEmitNotification(db, io, {
      targetCustomerSessionId: customerSessionId,
      type: 'ORDER_CHANGE_DECIDED',
      titleEn: approved
        ? `Request Approved (${updatedRequest.orderNumber})`
        : `Request Declined (${updatedRequest.orderNumber})`,
      titleNe: approved
        ? `अनुरोध स्वीकृत (${updatedRequest.orderNumber})`
        : `अनुरोध अस्वीकृत (${updatedRequest.orderNumber})`,
      messageEn: approved
        ? `Your ${updatedRequest.requestType.toLowerCase()} request was approved.${updatedRequest.reviewNote ? ` Note: ${updatedRequest.reviewNote}` : ''}`
        : `Your ${updatedRequest.requestType.toLowerCase()} request was declined: ${updatedRequest.reviewNote}`,
      messageNe: approved
        ? `तपाईंको अनुरोध स्वीकृत गरिएको छ।`
        : `तपाईंको अनुरोध अस्वीकृत गरिएको छ: ${updatedRequest.reviewNote}`,
      payload: {
        requestId: updatedRequest.id,
        orderId: updatedRequest.orderId,
        orderNumber: updatedRequest.orderNumber,
        status: updatedRequest.status,
      },
      entityType: 'order_request',
      entityId: updatedRequest.id,
      dedupKey: `order_req_dec:${updatedRequest.id}:CUSTOMER`,
    });

    io.to(`customer:${customerSessionId}`).emit('order-request:updated', updatedRequest);
  }

  io.to('role:OWNER')
    .to('role:ADMIN')
    .to('role:CHEF')
    .to('role:WAITER')
    .emit('order-request:updated', updatedRequest);

  return { request: updatedRequest, updatedBill };
}
