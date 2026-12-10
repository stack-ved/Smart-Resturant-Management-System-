import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  calculateBillTotals,
  roundMoney,
  type BillStatus,
  type CustomerOrder,
  type CustomerOrderItem,
  type OrderActivityLogEntry,
  type OrderItemAddonSnapshot,
  type OrderStatus,
  type SpiceLevel,
  type StaffOrder,
  type SyncConflictDetail,
} from '@rms/shared';
import { getRestaurantSettings } from '../routes/settings.routes.js';
import { getCurrentMenuVersion, recordIdempotentMutation } from './idempotency.service.js';
import { createAndEmitNotification } from './notification.service.js';
import {
  BusinessTimeError,
  getBusinessDayUtcRange,
  getCurrentBusinessDateCode,
} from '../utils/businessTime.js';

export class OrderDomainError extends Error {
  status: number;
  conflict?: SyncConflictDetail;
  constructor(status: number, message: string, conflict?: SyncConflictDetail) {
    super(message);
    this.status = status;
    this.conflict = conflict;
  }
}

export interface CreateOrderItemInput {
  menuItemId: string;
  sizeId?: string | null;
  spiceLevel?: SpiceLevel | null;
  addonIds: string[];
  quantity: number;
  specialInstructions: string;
}

export interface ExpectedOrderItemPrice {
  menuItemId: string;
  expectedUnitPrice?: number;
  expectedAddonsTotal?: number;
  expectedLineTotal?: number;
}

export interface CreateOrderInput {
  tableId: string;
  customerSessionId?: string | null;
  placedByStaffId?: string | null;
  placedByStaffName?: string | null;
  clientMutationId?: string;
  expectedMenuVersion?: number;
  expectedItems?: ExpectedOrderItemPrice[];
  customerName: string;
  customerPhone: string;
  items: CreateOrderItemInput[];
}

function generateOrderNumber(db: DatabaseSync): string {
  const datePart = getCurrentBusinessDateCode();
  const countRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM orders WHERE order_number LIKE ?")
    .get(`ORD-${datePart}-%`) as { cnt: number };
  const seq = Number(countRow.cnt ?? 0) + 1;
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `ORD-${datePart}-${String(seq).padStart(3, '0')}-${suffix}`;
}

function mapOrderItems(db: DatabaseSync, orderId: string): CustomerOrderItem[] {
  const rawItems = db
    .prepare('SELECT * FROM order_items WHERE order_id = ?')
    .all(orderId) as Array<Record<string, unknown>>;

  return rawItems.map((it) => {
    let addons: OrderItemAddonSnapshot[] = [];
    try {
      addons = JSON.parse(String(it.addons_json ?? '[]'));
    } catch {
      addons = [];
    }
    return {
      id: String(it.id),
      menuItemId: String(it.menu_item_id),
      itemNameEn: String(it.item_name_snapshot_en),
      itemNameNe: String(it.item_name_snapshot_ne ?? ''),
      sizeName: it.size_name_snapshot ? String(it.size_name_snapshot) : null,
      spiceLevel: it.spice_level ? (String(it.spice_level) as SpiceLevel) : null,
      addons,
      specialInstructions: String(it.special_instructions ?? ''),
      quantity: Number(it.quantity),
      unitPrice: Number(it.unit_price),
      addonsTotal: Number(it.addons_total ?? 0),
      lineTotal: Number(it.line_total),
    };
  });
}

function mapStaffOrderRow(db: DatabaseSync, r: Record<string, unknown>): StaffOrder {
  const id = String(r.id);
  const billLink = db
    .prepare(`
      SELECT b.id, b.status
      FROM bill_orders bo
      JOIN bills b ON b.id = bo.bill_id
      WHERE bo.order_id = ? AND b.status != 'VOID'
      LIMIT 1
    `)
    .get(id) as { id: string; status: string } | undefined;

  return {
    id,
    orderNumber: String(r.order_number),
    tableId: String(r.table_id),
    tableNumber: String(r.table_number),
    customerSessionId: r.customer_session_id ? String(r.customer_session_id) : '',
    customerName: String(r.customer_name),
    customerPhone: String(r.customer_phone),
    status: String(r.status) as OrderStatus,
    rejectionReason: r.rejection_reason ? String(r.rejection_reason) : null,
    subtotal: Number(r.subtotal),
    discountAmount: Number(r.discount_amount ?? 0),
    vatAmount: Number(r.vat_amount ?? 0),
    serviceChargeAmount: Number(r.service_charge_amount ?? 0),
    totalAmount: Number(r.total_amount),
    version: Number(r.version ?? 1),
    billId: billLink ? billLink.id : null,
    billStatus: billLink ? (billLink.status as BillStatus) : null,
    isPaid: billLink?.status === 'PAID',
    priorityRank: Number(r.priority_rank ?? 0),
    assignedChefId: r.assigned_chef_id ? String(r.assigned_chef_id) : null,
    assignedChefName: r.assigned_chef_name ? String(r.assigned_chef_name) : null,
    placedByStaffId: r.placed_by_staff_id ? String(r.placed_by_staff_id) : null,
    placedByStaffName: r.placed_by_staff_name ? String(r.placed_by_staff_name) : null,
    servedByStaffId: r.served_by_staff_id ? String(r.served_by_staff_id) : null,
    servedByStaffName: r.served_by_staff_name ? String(r.served_by_staff_name) : null,
    rejectedByStaffId: r.rejected_by_staff_id ? String(r.rejected_by_staff_id) : null,
    rejectedAt: r.rejected_at ? String(r.rejected_at) : null,
    items: mapOrderItems(db, id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    acceptedAt: r.accepted_at ? String(r.accepted_at) : null,
    preparingAt: r.preparing_at ? String(r.preparing_at) : null,
    readyAt: r.ready_at ? String(r.ready_at) : null,
    servedAt: r.served_at ? String(r.served_at) : null,
    completedAt: r.completed_at ? String(r.completed_at) : null,
  };
}

export function toCustomerOrderView(order: StaffOrder): CustomerOrder {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    tableId: order.tableId,
    tableNumber: order.tableNumber,
    customerSessionId: order.customerSessionId,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    status: order.status,
    rejectionReason: order.rejectionReason,
    subtotal: order.subtotal,
    discountAmount: order.discountAmount,
    vatAmount: order.vatAmount,
    serviceChargeAmount: order.serviceChargeAmount,
    totalAmount: order.totalAmount,
    version: order.version,
    billId: order.billId ?? null,
    billStatus: order.billStatus ?? null,
    isPaid: order.isPaid ?? false,
    items: order.items,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    acceptedAt: order.acceptedAt,
    preparingAt: order.preparingAt,
    readyAt: order.readyAt,
    servedAt: order.servedAt,
    completedAt: order.completedAt,
  };
}

export function getStaffOrderById(db: DatabaseSync, orderId: string): StaffOrder | null {
  const row = db
    .prepare(`
      SELECT
        o.*,
        t.table_number,
        ch.full_name AS assigned_chef_name,
        ps.full_name AS placed_by_staff_name,
        ss.full_name AS served_by_staff_name
      FROM orders o
      JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN staff ch ON ch.id = o.assigned_chef_id
      LEFT JOIN staff ps ON ps.id = o.placed_by_staff_id
      LEFT JOIN staff ss ON ss.id = o.served_by_staff_id
      WHERE o.id = ?
      LIMIT 1
    `)
    .get(orderId) as Record<string, unknown> | undefined;

  return row ? mapStaffOrderRow(db, row) : null;
}

export function listStaffOrders(
  db: DatabaseSync,
  filters: {
    status?: OrderStatus;
    tableId?: string;
    assignedChefId?: string;
    date?: string;
    search?: string;
    orderBy?: 'kitchen' | 'recent';
  } = {}
): StaffOrder[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.status) {
    clauses.push('o.status = ?');
    params.push(filters.status);
  }
  if (filters.tableId) {
    clauses.push('o.table_id = ?');
    params.push(filters.tableId);
  }
  if (filters.assignedChefId) {
    clauses.push('o.assigned_chef_id = ?');
    params.push(filters.assignedChefId);
  }
  if (filters.date) {
    try {
      const range = getBusinessDayUtcRange(filters.date);
      clauses.push('o.created_at >= ? AND o.created_at < ?');
      params.push(range.startUtcIso, range.endUtcIso);
    } catch (err) {
      if (err instanceof BusinessTimeError) {
        throw new OrderDomainError(400, err.message);
      }
      throw err;
    }
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      '(lower(o.order_number) LIKE ? OR lower(o.customer_name) LIKE ? OR lower(t.table_number) LIKE ?)'
    );
    params.push(q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const orderSql =
    filters.orderBy === 'kitchen'
      ? 'ORDER BY o.priority_rank DESC, o.created_at ASC'
      : 'ORDER BY o.created_at DESC';

  const rows = db
    .prepare(`
      SELECT
        o.*,
        t.table_number,
        ch.full_name AS assigned_chef_name,
        ps.full_name AS placed_by_staff_name,
        ss.full_name AS served_by_staff_name
      FROM orders o
      JOIN restaurant_tables t ON t.id = o.table_id
      LEFT JOIN staff ch ON ch.id = o.assigned_chef_id
      LEFT JOIN staff ps ON ps.id = o.placed_by_staff_id
      LEFT JOIN staff ss ON ss.id = o.served_by_staff_id
      ${whereSql}
      ${orderSql}
    `)
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map((r) => mapStaffOrderRow(db, r));
}

export function listCustomerOrdersForSession(
  db: DatabaseSync,
  sessionId: string,
  singleOrderId?: string
): CustomerOrder[] {
  const sql = `
    SELECT
      o.*,
      t.table_number,
      NULL AS assigned_chef_name,
      NULL AS placed_by_staff_name,
      NULL AS served_by_staff_name
    FROM orders o
    JOIN restaurant_tables t ON t.id = o.table_id
    WHERE o.customer_session_id = ?
    ${singleOrderId ? 'AND o.id = ?' : ''}
    ORDER BY o.created_at DESC
  `;
  const rows = (
    singleOrderId ? db.prepare(sql).all(sessionId, singleOrderId) : db.prepare(sql).all(sessionId)
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => toCustomerOrderView(mapStaffOrderRow(db, r)));
}

export function getOrderActivityHistory(db: DatabaseSync, orderId: string): OrderActivityLogEntry[] {
  const rows = db
    .prepare('SELECT * FROM order_activity_logs WHERE order_id = ? ORDER BY created_at ASC')
    .all(orderId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    orderId: String(r.order_id),
    actorType: String(r.actor_type) as OrderActivityLogEntry['actorType'],
    actorId: r.actor_id ? String(r.actor_id) : null,
    actorName: String(r.actor_name),
    action: String(r.action),
    details: (() => {
      try {
        return JSON.parse(String(r.details_json ?? '{}'));
      } catch {
        return {};
      }
    })(),
    createdAt: String(r.created_at),
  }));
}

export function emitOrderCreated(io: SocketIOServer, order: StaffOrder, db?: DatabaseSync): void {
  io.to('role:CHEF')
    .to('role:WAITER')
    .to('role:OWNER')
    .to('role:ADMIN')
    .emit('order:created', order);

  if (order.customerSessionId) {
    io.to(`customer:${order.customerSessionId}`).emit('order:created', toCustomerOrderView(order));
  }

  if (db) {
    for (const role of ['CHEF', 'WAITER', 'ADMIN'] as const) {
      createAndEmitNotification(db, io, {
        targetRole: role,
        type: 'ORDER_CREATED',
        titleEn: `New Order ${order.orderNumber}`,
        titleNe: `नयाँ अर्डर ${order.orderNumber}`,
        messageEn: `Table ${order.tableNumber} (${order.customerName}) placed ${order.items.length} item(s).`,
        messageNe: `टेबल ${order.tableNumber} (${order.customerName}) बाट नयाँ अर्डर आएको छ।`,
        payload: { orderId: order.id, orderNumber: order.orderNumber, tableNumber: order.tableNumber },
        entityType: 'order',
        entityId: order.id,
        dedupKey: `ord_created:${order.id}:${role}`,
      });
    }
  }
}

export function emitOrderUpdated(io: SocketIOServer, order: StaffOrder, db?: DatabaseSync): void {
  io.to('role:CHEF')
    .to('role:WAITER')
    .to('role:OWNER')
    .to('role:ADMIN')
    .emit('order:updated', order);

  if (order.status === 'READY') {
    io.to('role:WAITER')
      .to('role:OWNER')
      .to('role:ADMIN')
      .emit('order:ready', order);
  }

  if (order.customerSessionId) {
    io.to(`customer:${order.customerSessionId}`).emit('order:updated', toCustomerOrderView(order));
  }

  if (db) {
    if (order.status === 'READY') {
      createAndEmitNotification(db, io, {
        targetRole: 'WAITER',
        type: 'ORDER_READY',
        titleEn: `Order Ready: ${order.orderNumber}`,
        titleNe: `अर्डर तयार भयो: ${order.orderNumber}`,
        messageEn: `Table ${order.tableNumber} order is ready to serve.`,
        messageNe: `टेबल ${order.tableNumber} को अर्डर पस्कन तयार छ।`,
        payload: { orderId: order.id, orderNumber: order.orderNumber, tableNumber: order.tableNumber },
        entityType: 'order',
        entityId: order.id,
        dedupKey: `ord_ready:${order.id}:WAITER`,
      });
    }

    if (order.customerSessionId && (order.status === 'READY' || order.status === 'SERVED' || order.status === 'REJECTED')) {
      const titles: Record<string, { en: string; ne: string; msgEn: string; msgNe: string }> = {
        READY: {
          en: `Your Order ${order.orderNumber} is Ready!`,
          ne: `तपाईंको अर्डर ${order.orderNumber} तयार भयो!`,
          msgEn: `Your meal for Table ${order.tableNumber} is ready and will be served shortly.`,
          msgNe: `टेबल ${order.tableNumber} को परिकार तयार भएको छ।`,
        },
        SERVED: {
          en: `Order ${order.orderNumber} Served`,
          ne: `अर्डर ${order.orderNumber} पस्कियो`,
          msgEn: `Enjoy your meal! You can share feedback anytime.`,
          msgNe: `मिठो भोजनको शुभकामना! तपाईं आफ्नो प्रतिक्रिया दिन सक्नुहुन्छ।`,
        },
        REJECTED: {
          en: `Order ${order.orderNumber} Declined`,
          ne: `अर्डर ${order.orderNumber} अस्वीकृत भयो`,
          msgEn: order.rejectionReason || 'The kitchen could not fulfill this order.',
          msgNe: order.rejectionReason || 'भान्साले यो अर्डर पूरा गर्न सकेन।',
        },
      };
      const meta = titles[order.status];
      if (meta) {
        createAndEmitNotification(db, io, {
          targetCustomerSessionId: order.customerSessionId,
          type: `ORDER_${order.status}`,
          titleEn: meta.en,
          titleNe: meta.ne,
          messageEn: meta.msgEn,
          messageNe: meta.msgNe,
          payload: { orderId: order.id, orderNumber: order.orderNumber, status: order.status },
          entityType: 'order',
          entityId: order.id,
          dedupKey: `ord_${order.status.toLowerCase()}:${order.id}:CUSTOMER`,
        });
      }
    }
  }
}

export function createValidatedOrder(
  db: DatabaseSync,
  io: SocketIOServer,
  input: CreateOrderInput
): { order: StaffOrder; duplicate: boolean } {
  const effectiveMutationId = input.clientMutationId ?? crypto.randomUUID();

  if (input.clientMutationId) {
    const existingDup = db
      .prepare('SELECT id, customer_session_id, placed_by_staff_id FROM orders WHERE client_mutation_id = ? LIMIT 1')
      .get(input.clientMutationId) as
      | { id: string; customer_session_id: string | null; placed_by_staff_id: string | null }
      | undefined;

    if (existingDup) {
      const sameOwner = input.customerSessionId
        ? existingDup.customer_session_id === input.customerSessionId
        : existingDup.placed_by_staff_id === (input.placedByStaffId ?? null);

      if (!sameOwner) {
        throw new OrderDomainError(409, 'Duplicate submission conflict', {
          conflictType: 'DUPLICATE_CONFLICT',
          message: 'Order mutation ID belongs to another customer session or staff account.',
          affectedEntityType: 'order',
          affectedEntityId: existingDup.id,
          localAttempt: { clientMutationId: input.clientMutationId },
          authoritativeState: null,
          resolutions: ['DISMISS'],
        });
      }
      return {
        order: getStaffOrderById(db, existingDup.id)!,
        duplicate: true,
      };
    }
  }

  const settings = getRestaurantSettings(db);
  if (!settings) {
    throw new OrderDomainError(500, 'Restaurant settings missing');
  }

  const orderId = crypto.randomUUID();
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const tableCheck = db
      .prepare('SELECT id, table_number, status, is_active, merged_into_table_id FROM restaurant_tables WHERE id = ? LIMIT 1')
      .get(input.tableId) as
      | {
          id: string;
          table_number: string;
          status: string;
          is_active: number;
          merged_into_table_id: string | null;
        }
      | undefined;

    if (!tableCheck) {
      throw new OrderDomainError(404, 'Selected table not found');
    }
    if (tableCheck.is_active !== 1) {
      throw new OrderDomainError(403, 'This table is currently inactive');
    }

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
    const isOfflineValidation =
      input.expectedMenuVersion !== undefined || (input.expectedItems?.length ?? 0) > 0;
    const currentMenuVersion = getCurrentMenuVersion(db);

    for (let lineIdx = 0; lineIdx < input.items.length; lineIdx++) {
      const line = input.items[lineIdx];
      const expectedLine =
        input.expectedItems?.[lineIdx]?.menuItemId === line.menuItemId
          ? input.expectedItems[lineIdx]
          : input.expectedItems?.find((e) => e.menuItemId === line.menuItemId);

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
        if (isOfflineValidation) {
          throw new OrderDomainError(
            409,
            `"${itemRow ? String(itemRow.name_en) : 'Selected dish'}" is no longer available on the menu. Please review and resubmit your order.`,
            {
              conflictType: 'MENU_ITEM_UNAVAILABLE',
              message: `Menu item was removed or deactivated while offline.`,
              affectedEntityType: 'menu_item',
              affectedEntityId: line.menuItemId,
              localAttempt: { menuItemId: line.menuItemId, quantity: line.quantity },
              authoritativeState: { menuVersion: currentMenuVersion, isActive: false, isAvailable: false },
              resolutions: ['REVIEW_AND_RESUBMIT', 'ACCEPT_SERVER'],
            }
          );
        }
        throw new OrderDomainError(400, 'One or more selected menu items are no longer on the menu');
      }

      if (Number(itemRow.is_available) !== 1) {
        const msg = `"${String(itemRow.name_en)}" is currently unavailable and cannot be ordered.`;
        if (isOfflineValidation) {
          throw new OrderDomainError(409, `${msg} Please review and resubmit your order.`, {
            conflictType: 'MENU_ITEM_UNAVAILABLE',
            message: msg,
            affectedEntityType: 'menu_item',
            affectedEntityId: line.menuItemId,
            localAttempt: {
              menuItemId: line.menuItemId,
              itemNameEn: String(itemRow.name_en),
              quantity: line.quantity,
            },
            authoritativeState: {
              menuVersion: currentMenuVersion,
              itemNameEn: String(itemRow.name_en),
              isAvailable: false,
            },
            resolutions: ['REVIEW_AND_RESUBMIT', 'ACCEPT_SERVER'],
          });
        }
        throw new OrderDomainError(400, msg);
      }

      const itemSizes = db
        .prepare('SELECT * FROM menu_item_sizes WHERE menu_item_id = ?')
        .all(line.menuItemId) as Array<Record<string, unknown>>;

      let selectedSize: Record<string, unknown> | undefined;
      if (itemSizes.length > 0) {
        if (line.sizeId) {
          selectedSize = itemSizes.find((s) => String(s.id) === line.sizeId);
          if (!selectedSize) {
            throw new OrderDomainError(400, `Invalid size selection for "${String(itemRow.name_en)}"`);
          }
        } else {
          selectedSize = itemSizes.find((s) => Number(s.is_default) === 1) ?? itemSizes[0];
        }
      } else if (line.sizeId) {
        throw new OrderDomainError(400, `"${String(itemRow.name_en)}" does not support size selection`);
      }

      const spiceEnabled = Number(itemRow.spice_enabled ?? 1) === 1;
      let allowedSpices: string[] = [];
      try {
        allowedSpices = JSON.parse(String(itemRow.allowed_spice_levels ?? '[]'));
      } catch {
        allowedSpices = [];
      }

      if (line.spiceLevel && (!spiceEnabled || !allowedSpices.includes(line.spiceLevel))) {
        throw new OrderDomainError(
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
          throw new OrderDomainError(
            400,
            `Invalid or unavailable add-on selected for "${String(itemRow.name_en)}"`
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

      if (
        expectedLine &&
        ((expectedLine.expectedUnitPrice !== undefined &&
          Math.abs(unitPrice - expectedLine.expectedUnitPrice) > 0.005) ||
          (expectedLine.expectedAddonsTotal !== undefined &&
            Math.abs(addonsTotal - expectedLine.expectedAddonsTotal) > 0.005) ||
          (expectedLine.expectedLineTotal !== undefined &&
            Math.abs(lineTotal - expectedLine.expectedLineTotal) > 0.005))
      ) {
        throw new OrderDomainError(
          409,
          `Price changed for "${String(itemRow.name_en)}" while offline. Please review the updated menu price and resubmit.`,
          {
            conflictType: 'MENU_PRICE_CHANGED',
            message: `Price for "${String(itemRow.name_en)}" changed from Rs. ${(expectedLine.expectedUnitPrice ?? unitPrice).toFixed(2)} to Rs. ${unitPrice.toFixed(2)}.`,
            affectedEntityType: 'menu_item',
            affectedEntityId: line.menuItemId,
            localAttempt: {
              menuItemId: line.menuItemId,
              itemNameEn: String(itemRow.name_en),
              expectedUnitPrice: expectedLine.expectedUnitPrice,
              expectedAddonsTotal: expectedLine.expectedAddonsTotal,
              expectedLineTotal: expectedLine.expectedLineTotal,
            },
            authoritativeState: {
              menuVersion: currentMenuVersion,
              itemNameEn: String(itemRow.name_en),
              currentUnitPrice: unitPrice,
              currentAddonsTotal: addonsTotal,
              currentLineTotal: lineTotal,
            },
            resolutions: ['REVIEW_AND_RESUBMIT', 'ACCEPT_SERVER'],
          }
        );
      }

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

    const totals = calculateBillTotals({
      subtotal,
      vatPercent: settings.vatPercent,
      serviceChargeEnabled: settings.serviceChargeEnabled,
      serviceChargePercent: settings.serviceChargePercent,
    });

    const orderNumber = generateOrderNumber(db);

    if (input.customerSessionId) {
      db.prepare(`
        UPDATE customer_sessions
        SET customer_name = ?, customer_phone = ?
        WHERE id = ?
      `).run(input.customerName, input.customerPhone, input.customerSessionId);
    }

    db.prepare(`
      INSERT INTO orders (
        id, order_number, client_mutation_id, table_id, customer_session_id, placed_by_staff_id,
        customer_name, customer_phone, status, priority_rank,
        subtotal, discount_amount, vat_amount, service_charge_amount, total_amount,
        version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'NEW', 0, ?, 0, ?, ?, ?, 1, ?, ?)
    `).run(
      orderId,
      orderNumber,
      effectiveMutationId,
      tableCheck.id,
      input.customerSessionId ?? null,
      input.placedByStaffId ?? null,
      input.customerName,
      input.customerPhone,
      totals.subtotal,
      totals.vatAmount,
      totals.serviceChargeAmount,
      totals.totalAmount,
      now,
      now
    );

    const insertItem = db.prepare(`
      INSERT INTO order_items (
        id, order_id, menu_item_id, item_name_snapshot_en, item_name_snapshot_ne,
        size_name_snapshot, spice_level, addons_json, special_instructions,
        quantity, unit_price, addons_total, line_total
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const pi of preparedItems) {
      insertItem.run(
        pi.id,
        orderId,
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
    }

    db.prepare(`
      INSERT INTO order_activity_logs (
        id, order_id, actor_type, actor_id, actor_name, action, details_json, created_at
      ) VALUES (?, ?, ?, ?, ?, 'ORDER_CREATED', ?, ?)
    `).run(
      crypto.randomUUID(),
      orderId,
      input.placedByStaffId ? 'STAFF' : 'CUSTOMER',
      input.placedByStaffId ?? input.customerSessionId ?? null,
      input.placedByStaffName ?? input.customerName,
      JSON.stringify({
        orderNumber,
        tableNumber: tableCheck.table_number,
        itemCount: preparedItems.length,
        totalAmount: totals.totalAmount,
        placedVia: input.placedByStaffId ? 'WAITER_PORTAL' : 'CUSTOMER_QR',
      }),
      now
    );

    const targetOccupyId = tableCheck.merged_into_table_id ?? tableCheck.id;
    db.prepare(`
      UPDATE restaurant_tables
      SET status = CASE WHEN status = 'AVAILABLE' THEN 'OCCUPIED' ELSE status END,
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(now, targetOccupyId);

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    if (
      err instanceof OrderDomainError &&
      err.status === 409 &&
      err.conflict &&
      err.conflict.conflictType !== 'DUPLICATE_CONFLICT' &&
      input.clientMutationId
    ) {
      recordIdempotentMutation(db, {
        clientMutationId: input.clientMutationId,
        entityType: err.conflict.affectedEntityType,
        entityId: err.conflict.affectedEntityId,
        operation: input.placedByStaffId ? 'WAITER_ORDER_CREATE' : 'CUSTOMER_ORDER_CREATE',
        payload: { tableId: input.tableId, itemCount: input.items.length },
        status: 'CONFLICT',
        httpStatus: 409,
        responseBody: { error: err.message, conflict: err.conflict },
        actorKey: input.customerSessionId
          ? `customer:${input.customerSessionId}`
          : `staff:${input.placedByStaffId ?? 'unknown'}`,
        conflictReason: err.conflict.conflictType,
      });
    }
    throw err;
  }

  const created = getStaffOrderById(db, orderId)!;
  if (input.clientMutationId) {
    recordIdempotentMutation(db, {
      clientMutationId: input.clientMutationId,
      entityType: 'order',
      entityId: created.id,
      operation: input.placedByStaffId ? 'WAITER_ORDER_CREATE' : 'CUSTOMER_ORDER_CREATE',
      payload: { tableId: input.tableId, itemCount: input.items.length },
      status: 'APPLIED',
      httpStatus: 201,
      responseBody: { order: created },
      actorKey: input.customerSessionId
        ? `customer:${input.customerSessionId}`
        : `staff:${input.placedByStaffId ?? 'unknown'}`,
      serverVersion: created.version,
    });
  }
  emitOrderCreated(io, created, db);
  return { order: created, duplicate: false };
}
