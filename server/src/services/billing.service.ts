import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  calculateBillTotals,
  fromMinorUnits,
  roundMoney,
  toMinorUnits,
  type AdminPaymentDashboardSummary,
  type BillSummary,
  type BillType,
  type CustomerOrder,
  type DiscountRecord,
  type DiscountType,
  type PaymentMethod,
  type PaymentMethodConfig,
  type PaymentRecord,
  type PaymentStatus,
  type PaymentVerificationLog,
  type ReceiptDocument,
  type StaffRole,
} from '@rms/shared';
import { getRestaurantSettings } from '../routes/settings.routes.js';
import { recordAuditLog } from './audit.service.js';
import { createAndEmitNotification } from './notification.service.js';
import { getStaffOrderById, toCustomerOrderView } from './order.service.js';
import {
  BusinessTimeError,
  getBusinessDayUtcRange,
  getCurrentBusinessDateCode,
} from '../utils/businessTime.js';

export class BillingDomainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function generateSequentialCode(db: DatabaseSync, table: 'bills' | 'payments' | 'receipts', col: string, prefix: string): string {
  const datePart = getCurrentBusinessDateCode();
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM ${table} WHERE ${col} LIKE ?`)
    .get(`${prefix}-${datePart}-%`) as { cnt: number };
  const seq = Number(row.cnt ?? 0) + 1;
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${datePart}-${String(seq).padStart(3, '0')}-${suffix}`;
}

export function listPaymentConfigs(db: DatabaseSync, enabledOnly = false): PaymentMethodConfig[] {
  const rows = db
    .prepare(
      `SELECT * FROM payment_configs ${enabledOnly ? 'WHERE is_enabled = 1' : ''} ORDER BY CASE method WHEN 'ESEWA' THEN 1 WHEN 'KHALTI' THEN 2 WHEN 'BANK_TRANSFER' THEN 3 ELSE 4 END`
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    method: String(r.method) as PaymentMethod,
    isEnabled: Number(r.is_enabled) === 1,
    displayNameEn: String(r.display_name_en),
    displayNameNe: String(r.display_name_ne),
    accountName: String(r.account_name ?? ''),
    accountNumber: String(r.account_number ?? ''),
    bankName: String(r.bank_name ?? ''),
    qrImageUrl: r.qr_image_url ? String(r.qr_image_url) : null,
    instructionsEn: String(r.instructions_en ?? ''),
    instructionsNe: String(r.instructions_ne ?? ''),
    updatedAt: String(r.updated_at),
  }));
}

function mapPaymentRow(r: Record<string, unknown>): PaymentRecord {
  return {
    id: String(r.id),
    paymentNumber: String(r.payment_number),
    billId: String(r.bill_id),
    billNumber: r.bill_number ? String(r.bill_number) : undefined,
    tableNumber: r.table_number ? String(r.table_number) : undefined,
    method: String(r.method) as PaymentMethod,
    amount: Number(r.amount),
    status: String(r.status) as PaymentStatus,
    transactionReference: String(r.transaction_reference ?? ''),
    evidenceImageUrl: r.evidence_image_url ? String(r.evidence_image_url) : null,
    submittedByCustomerSessionId: r.submitted_by_customer_session_id
      ? String(r.submitted_by_customer_session_id)
      : null,
    submittedByCustomerName: String(r.submitted_by_customer_name ?? ''),
    verifiedByStaffId: r.verified_by_staff_id ? String(r.verified_by_staff_id) : null,
    verifiedByStaffName: r.verified_by_staff_name ? String(r.verified_by_staff_name) : null,
    verificationNote: String(r.verification_note ?? ''),
    verifiedAt: r.verified_at ? String(r.verified_at) : null,
    version: Number(r.version ?? 1),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function getBillById(db: DatabaseSync, billId: string): BillSummary | null {
  const row = db
    .prepare(`
      SELECT b.*, t.table_number
      FROM bills b
      JOIN restaurant_tables t ON t.id = b.table_id
      WHERE b.id = ?
      LIMIT 1
    `)
    .get(billId) as Record<string, unknown> | undefined;

  if (!row) return null;

  const boRows = db
    .prepare('SELECT order_id FROM bill_orders WHERE bill_id = ?')
    .all(billId) as Array<{ order_id: string }>;

  const orders: CustomerOrder[] = [];
  for (const bo of boRows) {
    const ord = getStaffOrderById(db, bo.order_id);
    if (ord) orders.push(toCustomerOrderView(ord));
  }

  const discountRows = db
    .prepare(`
      SELECT d.*, s.full_name AS applied_by_name
      FROM discounts d
      LEFT JOIN staff s ON s.id = d.applied_by_staff_id
      WHERE d.bill_id = ?
      ORDER BY d.created_at ASC
    `)
    .all(billId) as Array<Record<string, unknown>>;

  const discounts: DiscountRecord[] = discountRows.map((d) => ({
    id: String(d.id),
    billId: String(d.bill_id),
    discountType: String(d.discount_type) as DiscountType,
    value: Number(d.value),
    amountDeducted: Number(d.amount_deducted),
    reason: String(d.reason),
    validUntil: d.valid_until ? String(d.valid_until) : null,
    appliedByStaffId: String(d.applied_by_staff_id),
    appliedByName: d.applied_by_name ? String(d.applied_by_name) : null,
    createdAt: String(d.created_at),
  }));

  const paymentRows = db
    .prepare(`
      SELECT p.*, vs.full_name AS verified_by_staff_name
      FROM payments p
      LEFT JOIN staff vs ON vs.id = p.verified_by_staff_id
      WHERE p.bill_id = ?
      ORDER BY p.created_at DESC
    `)
    .all(billId) as Array<Record<string, unknown>>;

  const payments = paymentRows.map(mapPaymentRow);
  const paidMinor = payments
    .filter((p) => p.status === 'VERIFIED')
    .reduce((sum, p) => sum + toMinorUnits(p.amount), 0);
  const totalMinor = toMinorUnits(Number(row.total_amount));
  const remainingMinor = Math.max(0, totalMinor - paidMinor);

  const uniqueCustomerNames = Array.from(
    new Set(orders.map((o) => o.customerName).filter((n) => n.trim().length > 0))
  );

  return {
    id: String(row.id),
    billNumber: String(row.bill_number),
    billType: String(row.bill_type) as BillType,
    tableId: String(row.table_id),
    tableNumber: String(row.table_number),
    customerSessionId: row.customer_session_id ? String(row.customer_session_id) : null,
    customerName:
      uniqueCustomerNames.length > 0 ? uniqueCustomerNames.join(', ') : 'Table Guest',
    orderIds: orders.map((o) => o.id),
    orderNumbers: orders.map((o) => o.orderNumber),
    orders,
    subtotal: Number(row.subtotal),
    discountAmount: Number(row.discount_amount),
    discounts,
    vatPercent: Number(row.vat_percent),
    vatAmount: Number(row.vat_amount),
    serviceChargePercent: Number(row.service_charge_percent),
    serviceChargeAmount: Number(row.service_charge_amount),
    totalAmount: Number(row.total_amount),
    paidAmount: fromMinorUnits(paidMinor),
    remainingAmount: fromMinorUnits(remainingMinor),
    status: String(row.status) as BillSummary['status'],
    payments,
    version: Number(row.version ?? 1),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getActiveBillForOrder(db: DatabaseSync, orderId: string): BillSummary | null {
  const row = db
    .prepare(`
      SELECT b.id
      FROM bill_orders bo
      JOIN bills b ON b.id = bo.bill_id
      WHERE bo.order_id = ? AND b.status != 'VOID'
      LIMIT 1
    `)
    .get(orderId) as { id: string } | undefined;

  return row ? getBillById(db, row.id) : null;
}

export function sanitizeBillForCustomer(bill: BillSummary, viewerSessionId: string): BillSummary {
  const sanitizedOrders = bill.orders.map((ord) =>
    ord.customerSessionId === viewerSessionId
      ? ord
      : {
          ...ord,
          customerPhone: '',
        }
  );

  const sanitizedPayments = bill.payments.filter(
    (p) =>
      p.submittedByCustomerSessionId === viewerSessionId ||
      (p.method === 'CASH' && !p.submittedByCustomerSessionId)
  );

  return {
    ...bill,
    orders: sanitizedOrders,
    payments: sanitizedPayments,
  };
}

export function sanitizeReceiptForCustomer(
  receipt: ReceiptDocument,
  bill: BillSummary,
  viewerSessionId: string
): ReceiptDocument {
  const verifiedPayments = bill.payments.filter((p) => p.status === 'VERIFIED');
  const latestPayment = verifiedPayments[0] ?? bill.payments[0] ?? null;
  const canSeeTxRef =
    !latestPayment?.submittedByCustomerSessionId ||
    latestPayment.submittedByCustomerSessionId === viewerSessionId;

  return {
    ...receipt,
    transactionReference: canSeeTxRef ? receipt.transactionReference : '',
  };
}

export function listBillsForCustomerSession(db: DatabaseSync, sessionId: string): BillSummary[] {
  const rows = db
    .prepare(`
      SELECT DISTINCT b.id
      FROM bills b
      LEFT JOIN bill_orders bo ON bo.bill_id = b.id
      LEFT JOIN orders o ON o.id = bo.order_id
      WHERE b.status != 'VOID'
        AND (b.customer_session_id = ? OR o.customer_session_id = ?)
      ORDER BY b.created_at DESC
    `)
    .all(sessionId, sessionId) as Array<{ id: string }>;

  return rows
    .map((r) => getBillById(db, r.id))
    .filter((b): b is BillSummary => b !== null)
    .map((b) => sanitizeBillForCustomer(b, sessionId));
}

function getOwningCustomerSessionIdsForBill(db: DatabaseSync, billId: string): string[] {
  const rows = db
    .prepare(`
      SELECT DISTINCT o.customer_session_id
      FROM bill_orders bo
      JOIN orders o ON o.id = bo.order_id
      WHERE bo.bill_id = ? AND o.customer_session_id IS NOT NULL
    `)
    .all(billId) as Array<{ customer_session_id: string }>;
  return rows.map((r) => r.customer_session_id);
}

function emitBillUpdateToAuthorized(db: DatabaseSync, io: SocketIOServer, bill: BillSummary): void {
  io.to('role:OWNER').to('role:ADMIN').emit('bill:updated', bill);
  io.to('role:WAITER').emit('bill:status', {
    id: bill.id,
    billNumber: bill.billNumber,
    tableId: bill.tableId,
    status: bill.status,
    totalAmount: bill.totalAmount,
  });

  const sessionIds = new Set<string>(getOwningCustomerSessionIdsForBill(db, bill.id));
  if (bill.customerSessionId) sessionIds.add(bill.customerSessionId);
  for (const sid of sessionIds) {
    io.to(`customer:${sid}`).emit('bill:updated', sanitizeBillForCustomer(bill, sid));
  }
}

function emitPaidOrdersUpdated(db: DatabaseSync, io: SocketIOServer, bill: BillSummary): void {
  if (bill.status !== 'PAID') return;
  for (const ordSummary of bill.orders) {
    const freshOrder = getStaffOrderById(db, ordSummary.id);
    if (!freshOrder) continue;
    io.to('role:KITCHEN').to('role:WAITER').to('role:OWNER').to('role:ADMIN').emit('order:updated', freshOrder);
    if (freshOrder.customerSessionId) {
      io.to(`customer:${freshOrder.customerSessionId}`).emit('order:updated', toCustomerOrderView(freshOrder));
    }
  }
}

export function createBillForOrders(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    billType: BillType;
    tableId: string;
    orderIds: string[];
    customerSessionId?: string | null;
    createdByStaffId?: string | null;
    actorRole?: StaffRole | null;
    clientMutationId?: string;
  }
): { bill: BillSummary; duplicate: boolean } {
  const uniqueOrderIds = Array.from(new Set(input.orderIds));
  if (uniqueOrderIds.length === 0) {
    throw new BillingDomainError(400, 'At least one order is required to create a bill');
  }

  if (input.clientMutationId) {
    const existing = db
      .prepare('SELECT id FROM bills WHERE client_mutation_id = ? LIMIT 1')
      .get(input.clientMutationId) as { id: string } | undefined;
    if (existing) {
      return { bill: getBillById(db, existing.id)!, duplicate: true };
    }
  }

  // For single-order individual bill requests without explicit clientMutationId, return existing active bill if already billed as INDIVIDUAL
  if (input.billType === 'INDIVIDUAL' && uniqueOrderIds.length === 1) {
    const existingForOrder = getActiveBillForOrder(db, uniqueOrderIds[0]);
    if (existingForOrder && existingForOrder.billType === 'INDIVIDUAL') {
      return { bill: existingForOrder, duplicate: true };
    }
  }

  const settings = getRestaurantSettings(db);
  if (!settings) {
    throw new BillingDomainError(500, 'Restaurant settings not configured');
  }

  const billId = crypto.randomUUID();
  const now = new Date().toISOString();
  const effectiveMutationId = input.clientMutationId ?? crypto.randomUUID();

  db.exec('BEGIN IMMEDIATE;');
  try {
    // Verify target table and any merged child tables belonging to it
    const targetTable = db
      .prepare('SELECT id, table_number, merged_into_table_id FROM restaurant_tables WHERE id = ? LIMIT 1')
      .get(input.tableId) as
      | { id: string; table_number: string; merged_into_table_id: string | null }
      | undefined;

    if (!targetTable) {
      throw new BillingDomainError(404, 'Table not found');
    }

    const effectiveParentId = targetTable.merged_into_table_id ?? targetTable.id;
    const childTableRows = db
      .prepare('SELECT id FROM restaurant_tables WHERE merged_into_table_id = ?')
      .all(effectiveParentId) as Array<{ id: string }>;
    const allowedTableIds = new Set<string>([
      effectiveParentId,
      targetTable.id,
      ...childTableRows.map((c) => c.id),
    ]);

    let subtotalMinor = 0;
    let derivedSessionId: string | null = input.customerSessionId ?? null;

    for (const orderId of uniqueOrderIds) {
      const orderRow = db
        .prepare('SELECT id, order_number, table_id, customer_session_id, status FROM orders WHERE id = ? LIMIT 1')
        .get(orderId) as
        | {
            id: string;
            order_number: string;
            table_id: string;
            customer_session_id: string | null;
            status: string;
          }
        | undefined;

      if (!orderRow) {
        throw new BillingDomainError(404, `Order ${orderId} not found`);
      }
      if (orderRow.status === 'REJECTED' || orderRow.status === 'CANCELLED') {
        throw new BillingDomainError(
          400,
          `Order ${orderRow.order_number} is ${orderRow.status.toLowerCase()} and cannot be billed`
        );
      }
      if (!allowedTableIds.has(orderRow.table_id)) {
        throw new BillingDomainError(
          400,
          `Order ${orderRow.order_number} does not belong to this table`
        );
      }

      // Prevent double billing across any active (non-VOID) bill
      const alreadyBilled = db
        .prepare(`
          SELECT b.bill_number
          FROM bill_orders bo
          JOIN bills b ON b.id = bo.bill_id
          WHERE bo.order_id = ? AND b.status != 'VOID'
          LIMIT 1
        `)
        .get(orderId) as { bill_number: string } | undefined;

      if (alreadyBilled) {
        throw new BillingDomainError(
          409,
          `Order ${orderRow.order_number} is already included in bill ${alreadyBilled.bill_number}`
        );
      }

      // Recalculate order subtotal strictly from trusted persisted order_items
      const itemSumRow = db
        .prepare('SELECT COALESCE(SUM(line_total), 0) AS item_sum FROM order_items WHERE order_id = ?')
        .get(orderId) as { item_sum: number };
      subtotalMinor += toMinorUnits(Number(itemSumRow.item_sum ?? 0));

      if (!derivedSessionId && input.billType === 'INDIVIDUAL') {
        derivedSessionId = orderRow.customer_session_id;
      }
    }

    const totals = calculateBillTotals({
      subtotal: fromMinorUnits(subtotalMinor),
      vatPercent: settings.vatPercent,
      serviceChargeEnabled: settings.serviceChargeEnabled,
      serviceChargePercent: settings.serviceChargePercent,
    });

    const billNumber = generateSequentialCode(db, 'bills', 'bill_number', 'BILL');

    db.prepare(`
      INSERT INTO bills (
        id, bill_number, client_mutation_id, bill_type, table_id, customer_session_id,
        subtotal, discount_amount, vat_percent, vat_amount,
        service_charge_percent, service_charge_amount, total_amount,
        status, version, created_by_staff_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'UNPAID', 1, ?, ?, ?)
    `).run(
      billId,
      billNumber,
      effectiveMutationId,
      input.billType,
      effectiveParentId,
      input.billType === 'INDIVIDUAL' ? derivedSessionId : null,
      totals.subtotal,
      settings.vatPercent,
      totals.vatAmount,
      settings.serviceChargeEnabled ? settings.serviceChargePercent : 0,
      totals.serviceChargeAmount,
      totals.totalAmount,
      input.createdByStaffId ?? null,
      now,
      now
    );

    const insertLink = db.prepare('INSERT INTO bill_orders (bill_id, order_id) VALUES (?, ?)');
    for (const orderId of uniqueOrderIds) {
      insertLink.run(billId, orderId);
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const created = getBillById(db, billId)!;
  recordAuditLog(db, {
    actorStaffId: input.createdByStaffId ?? null,
    actorRole: input.actorRole ?? null,
    action: 'BILL_CREATED',
    entityType: 'bill',
    entityId: billId,
    details: {
      billNumber: created.billNumber,
      billType: created.billType,
      orderIds: uniqueOrderIds,
      totalAmount: created.totalAmount,
    },
  });

  emitBillUpdateToAuthorized(db, io, created);
  return { bill: created, duplicate: false };
}

export function applyDiscountToBill(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    billId: string;
    discountType: DiscountType;
    value: number;
    reason: string;
    validUntil?: string | null;
    staffId: string;
    staffRole: StaffRole;
  }
): BillSummary {
  if (input.validUntil && new Date(input.validUntil).getTime() <= Date.now()) {
    throw new BillingDomainError(400, 'Discount validity period must be in the future');
  }

  if (input.discountType === 'PERCENTAGE' && (input.value <= 0 || input.value > 100)) {
    throw new BillingDomainError(400, 'Percentage discount must be between 0 and 100');
  }

  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const billRow = db
      .prepare('SELECT * FROM bills WHERE id = ? LIMIT 1')
      .get(input.billId) as Record<string, unknown> | undefined;

    if (!billRow) {
      throw new BillingDomainError(404, 'Bill not found');
    }
    if (billRow.status === 'VOID' || billRow.status === 'PAID') {
      throw new BillingDomainError(400, `Cannot apply discount to a ${String(billRow.status).toLowerCase()} bill`);
    }

    const pendingVerification = db
      .prepare("SELECT id FROM payments WHERE bill_id = ? AND status = 'SUBMITTED_FOR_VERIFICATION' LIMIT 1")
      .get(input.billId) as { id: string } | undefined;
    if (pendingVerification) {
      throw new BillingDomainError(
        409,
        'Cannot modify bill discount while an online payment is awaiting verification'
      );
    }

    const subtotalMinor = toMinorUnits(Number(billRow.subtotal));
    const existingDiscountMinor = toMinorUnits(Number(billRow.discount_amount ?? 0));
    const remainingEligibleMinor = Math.max(0, subtotalMinor - existingDiscountMinor);

    let newDeductedMinor = 0;
    if (input.discountType === 'PERCENTAGE') {
      newDeductedMinor = Math.round((subtotalMinor * input.value) / 100);
      if (newDeductedMinor > remainingEligibleMinor) {
        throw new BillingDomainError(400, 'Total discount cannot exceed bill subtotal');
      }
    } else {
      newDeductedMinor = toMinorUnits(input.value);
      if (newDeductedMinor > remainingEligibleMinor) {
        throw new BillingDomainError(400, 'Fixed discount cannot exceed remaining eligible subtotal');
      }
    }

    const totalDiscountMinor = existingDiscountMinor + newDeductedMinor;
    const vatPercent = Number(billRow.vat_percent ?? 0);
    const scPercent = Number(billRow.service_charge_percent ?? 0);

    const recalculated = calculateBillTotals({
      subtotal: fromMinorUnits(subtotalMinor),
      discountType: 'FIXED',
      discountValue: fromMinorUnits(totalDiscountMinor),
      vatPercent,
      serviceChargeEnabled: scPercent > 0,
      serviceChargePercent: scPercent,
    });

    const verifiedSumRow = db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS paid_sum FROM payments WHERE bill_id = ? AND status = 'VERIFIED'")
      .get(input.billId) as { paid_sum: number };
    const paidMinor = toMinorUnits(Number(verifiedSumRow.paid_sum ?? 0));
    if (toMinorUnits(recalculated.totalAmount) < paidMinor) {
      throw new BillingDomainError(
        400,
        'Discount cannot reduce bill total below already verified payments'
      );
    }

    db.prepare(`
      INSERT INTO discounts (
        id, bill_id, discount_type, value, amount_deducted, reason, valid_until, applied_by_staff_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      input.billId,
      input.discountType,
      input.value,
      fromMinorUnits(newDeductedMinor),
      input.reason,
      input.validUntil ?? null,
      input.staffId,
      now
    );

    db.prepare(`
      UPDATE bills
      SET discount_amount = ?,
          service_charge_amount = ?,
          vat_amount = ?,
          total_amount = ?,
          version = version + 1,
          updated_at = ?
      WHERE id = ?
    `).run(
      recalculated.discountAmount,
      recalculated.serviceChargeAmount,
      recalculated.vatAmount,
      recalculated.totalAmount,
      now,
      input.billId
    );

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updated = getBillById(db, input.billId)!;
  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'BILL_DISCOUNT_APPLIED',
    entityType: 'bill',
    entityId: input.billId,
    details: {
      billNumber: updated.billNumber,
      discountType: input.discountType,
      value: input.value,
      reason: input.reason,
      newTotal: updated.totalAmount,
    },
  });

  emitBillUpdateToAuthorized(db, io, updated);
  return updated;
}

export function submitCustomerPayment(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    billId: string;
    method: PaymentMethod;
    amount?: number;
    transactionReference: string;
    evidenceImageUrl?: string | null;
    customerSessionId: string;
    customerName: string;
    clientMutationId?: string;
  }
): { payment: PaymentRecord; bill: BillSummary; duplicate: boolean } {
  if (input.clientMutationId) {
    const existingDup = db
      .prepare('SELECT id, bill_id FROM payments WHERE client_mutation_id = ? LIMIT 1')
      .get(input.clientMutationId) as { id: string; bill_id: string } | undefined;
    if (existingDup) {
      const bill = getBillById(db, existingDup.bill_id)!;
      const payment = bill.payments.find((p) => p.id === existingDup.id)!;
      return { payment, bill, duplicate: true };
    }
  }

  const isOnline = input.method !== 'CASH';
  if (isOnline && input.transactionReference.trim().length < 3) {
    throw new BillingDomainError(
      400,
      'Transaction reference / code is required for online or bank transfer payments'
    );
  }

  const paymentId = crypto.randomUUID();
  const now = new Date().toISOString();
  const effectiveMutationId = input.clientMutationId ?? crypto.randomUUID();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const configRow = db
      .prepare('SELECT is_enabled FROM payment_configs WHERE method = ? LIMIT 1')
      .get(input.method) as { is_enabled: number } | undefined;
    if (!configRow || configRow.is_enabled !== 1) {
      throw new BillingDomainError(400, `Payment method ${input.method} is currently disabled`);
    }

    const bill = getBillById(db, input.billId);
    if (!bill) {
      throw new BillingDomainError(404, 'Bill not found');
    }
    if (bill.status === 'VOID' || bill.status === 'PAID') {
      throw new BillingDomainError(400, `Bill ${bill.billNumber} is already ${bill.status.toLowerCase()}`);
    }

    // Ownership authorization: customer session must own the bill or one of its orders
    const ownerSessions = getOwningCustomerSessionIdsForBill(db, bill.id);
    if (bill.customerSessionId !== input.customerSessionId && !ownerSessions.includes(input.customerSessionId)) {
      throw new BillingDomainError(403, 'Forbidden: you do not own this bill');
    }

    // Prevent duplicate pending/submitted submission covering the bill or reusing same reference
    const pendingSumMinor = bill.payments
      .filter((p) => p.status === 'PENDING' || p.status === 'SUBMITTED_FOR_VERIFICATION')
      .reduce((s, p) => s + toMinorUnits(p.amount), 0);
    const remainingAfterPendingMinor = Math.max(
      0,
      toMinorUnits(bill.remainingAmount) - pendingSumMinor
    );

    if (remainingAfterPendingMinor <= 0) {
      throw new BillingDomainError(
        409,
        'A payment submission for this bill is already awaiting verification or cash confirmation'
      );
    }

    if (isOnline) {
      const dupRef = db
        .prepare(`
          SELECT id FROM payments
          WHERE bill_id = ? AND method = ? AND lower(transaction_reference) = lower(?)
            AND status IN ('SUBMITTED_FOR_VERIFICATION', 'VERIFIED')
          LIMIT 1
        `)
        .get(bill.id, input.method, input.transactionReference.trim()) as { id: string } | undefined;
      if (dupRef) {
        throw new BillingDomainError(409, 'This transaction reference has already been submitted');
      }
    }

    const payMinor = input.amount
      ? Math.min(remainingAfterPendingMinor, toMinorUnits(input.amount))
      : remainingAfterPendingMinor;

    const initialStatus: PaymentStatus = isOnline ? 'SUBMITTED_FOR_VERIFICATION' : 'PENDING';
    const paymentNumber = generateSequentialCode(db, 'payments', 'payment_number', 'PAY');

    db.prepare(`
      INSERT INTO payments (
        id, payment_number, client_mutation_id, bill_id, method, amount, status,
        transaction_reference, evidence_image_url, submitted_by_customer_session_id,
        submitted_by_customer_name, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      paymentId,
      paymentNumber,
      effectiveMutationId,
      bill.id,
      input.method,
      fromMinorUnits(payMinor),
      initialStatus,
      input.transactionReference.trim(),
      input.evidenceImageUrl ?? null,
      input.customerSessionId,
      input.customerName || bill.customerName,
      now,
      now
    );

    db.prepare(`
      INSERT INTO payment_verifications (id, payment_id, action, actor_type, note, created_at)
      VALUES (?, ?, 'SUBMITTED', 'CUSTOMER', ?, ?)
    `).run(
      crypto.randomUUID(),
      paymentId,
      isOnline
        ? `Submitted ${input.method} reference: ${input.transactionReference.trim()}`
        : 'Customer selected Cash payment',
      now
    );

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updatedBill = getBillById(db, input.billId)!;
  const payment = updatedBill.payments.find((p) => p.id === paymentId)!;

  io.to('role:OWNER').to('role:ADMIN').emit('payment:submitted', {
    payment,
    billNumber: updatedBill.billNumber,
    tableNumber: updatedBill.tableNumber,
  });
  createAndEmitNotification(db, io, {
    targetRole: 'ADMIN',
    type: payment.method === 'CASH' ? 'CASH_PAYMENT_REQUESTED' : 'PAYMENT_SUBMITTED',
    titleEn: `Payment Submitted (${updatedBill.billNumber})`,
    titleNe: `भुक्तानी पेश गरियो (${updatedBill.billNumber})`,
    messageEn: `Table ${updatedBill.tableNumber}: ${payment.method} Rs. ${payment.amount.toFixed(2)}`,
    messageNe: `टेबल ${updatedBill.tableNumber}: ${payment.method} रू. ${payment.amount.toFixed(2)}`,
    payload: {
      paymentId: payment.id,
      billId: updatedBill.id,
      billNumber: updatedBill.billNumber,
      method: payment.method,
      amount: payment.amount,
    },
    entityType: 'payment',
    entityId: payment.id,
    dedupKey: `pay_sub:${payment.id}:ADMIN`,
  });
  emitBillUpdateToAuthorized(db, io, updatedBill);

  return { payment, bill: updatedBill, duplicate: false };
}

function reconcileBillAndIssueReceipt(db: DatabaseSync, billId: string, triggerPaymentId: string, now: string): void {
  const bill = getBillById(db, billId);
  if (!bill) return;

  const paidMinor = toMinorUnits(bill.paidAmount);
  const totalMinor = toMinorUnits(bill.totalAmount);
  const nextStatus = paidMinor >= totalMinor ? 'PAID' : paidMinor > 0 ? 'PARTIALLY_PAID' : 'UNPAID';

  db.prepare('UPDATE bills SET status = ?, version = version + 1, updated_at = ? WHERE id = ?').run(
    nextStatus,
    now,
    billId
  );

  if (nextStatus === 'PAID') {
    const existingReceipt = db
      .prepare('SELECT id FROM receipts WHERE bill_id = ? LIMIT 1')
      .get(billId) as { id: string } | undefined;

    if (!existingReceipt) {
      const receiptNumber = generateSequentialCode(db, 'receipts', 'receipt_number', 'RCP');
      const doc = buildReceiptDocument(db, billId, receiptNumber, now);
      db.prepare(`
        INSERT INTO receipts (id, receipt_number, bill_id, payment_id, snapshot_json, issued_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), receiptNumber, billId, triggerPaymentId, JSON.stringify(doc), now);
    }
  }
}

export function verifyOnlinePayment(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    paymentId: string;
    decision: 'APPROVE' | 'REJECT';
    note: string;
    staffId: string;
    staffName: string;
    staffRole: StaffRole;
  }
): { payment: PaymentRecord; bill: BillSummary } {
  if (input.decision === 'REJECT' && input.note.trim().length < 3) {
    throw new BillingDomainError(400, 'Rejection reason is required (min 3 characters)');
  }

  const now = new Date().toISOString();
  let billId = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    const payRow = db
      .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
      .get(input.paymentId) as Record<string, unknown> | undefined;

    if (!payRow) {
      throw new BillingDomainError(404, 'Payment record not found');
    }
    if (String(payRow.method) === 'CASH') {
      throw new BillingDomainError(400, 'Use cash confirmation endpoint for cash payments');
    }
    if (payRow.status === 'VERIFIED' || payRow.status === 'REJECTED') {
      throw new BillingDomainError(
        409,
        `Payment has already been ${String(payRow.status).toLowerCase()}`
      );
    }
    if (payRow.status !== 'SUBMITTED_FOR_VERIFICATION') {
      throw new BillingDomainError(400, 'Payment is not in verification queue');
    }

    billId = String(payRow.bill_id);
    if (input.decision === 'APPROVE') {
      const parentBillRow = db
        .prepare('SELECT status FROM bills WHERE id = ? LIMIT 1')
        .get(billId) as { status: string } | undefined;
      if (!parentBillRow || parentBillRow.status === 'VOID' || parentBillRow.status === 'PAID') {
        throw new BillingDomainError(
          409,
          `Cannot approve payment because bill is already ${parentBillRow?.status?.toLowerCase() ?? 'missing'}`
        );
      }
    }
    const nextStatus: PaymentStatus = input.decision === 'APPROVE' ? 'VERIFIED' : 'REJECTED';

    const updateRes = db
      .prepare(`
        UPDATE payments
        SET status = ?,
            verified_by_staff_id = ?,
            verification_note = ?,
            verified_at = ?,
            version = version + 1,
            updated_at = ?
        WHERE id = ? AND version = ?
      `)
      .run(
        nextStatus,
        input.staffId,
        input.note.trim(),
        now,
        now,
        input.paymentId,
        Number(payRow.version)
      );

    if (updateRes.changes === 0) {
      throw new BillingDomainError(409, 'Concurrent payment modification detected');
    }

    db.prepare(`
      INSERT INTO payment_verifications (
        id, payment_id, action, actor_type, actor_staff_id, note, created_at
      ) VALUES (?, ?, ?, 'STAFF', ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      input.paymentId,
      input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
      input.staffId,
      input.note.trim(),
      now
    );

    if (input.decision === 'APPROVE') {
      reconcileBillAndIssueReceipt(db, billId, input.paymentId, now);
    }

    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updatedBill = getBillById(db, billId)!;
  const payment = updatedBill.payments.find((p) => p.id === input.paymentId)!;

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: input.decision === 'APPROVE' ? 'PAYMENT_VERIFIED' : 'PAYMENT_REJECTED',
    entityType: 'payment',
    entityId: input.paymentId,
    details: {
      paymentNumber: payment.paymentNumber,
      billNumber: updatedBill.billNumber,
      method: payment.method,
      amount: payment.amount,
      note: input.note,
    },
  });

  notifyPaymentUpdated(db, io, payment, updatedBill);
  emitPaidOrdersUpdated(db, io, updatedBill);
  return { payment, bill: updatedBill };
}

export function confirmCashPayment(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    paymentId?: string;
    billId?: string;
    note: string;
    staffId: string;
    staffRole: StaffRole;
  }
): { payment: PaymentRecord; bill: BillSummary } {
  const now = new Date().toISOString();
  let targetBillId = '';
  let targetPaymentId = '';

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (input.paymentId) {
      const payRow = db
        .prepare('SELECT * FROM payments WHERE id = ? LIMIT 1')
        .get(input.paymentId) as Record<string, unknown> | undefined;

      if (!payRow) {
        throw new BillingDomainError(404, 'Cash payment record not found');
      }
      if (String(payRow.method) !== 'CASH') {
        throw new BillingDomainError(400, 'Selected payment is not a cash payment');
      }
      if (payRow.status === 'VERIFIED') {
        throw new BillingDomainError(409, 'Cash payment has already been confirmed');
      }

      targetPaymentId = String(payRow.id);
      targetBillId = String(payRow.bill_id);

      db.prepare(`
        UPDATE payments
        SET status = 'VERIFIED',
            verified_by_staff_id = ?,
            verification_note = ?,
            verified_at = ?,
            version = version + 1,
            updated_at = ?
        WHERE id = ?
      `).run(input.staffId, input.note.trim() || 'Cash received', now, now, targetPaymentId);
    } else if (input.billId) {
      const bill = getBillById(db, input.billId);
      if (!bill) {
        throw new BillingDomainError(404, 'Bill not found');
      }
      if (bill.status === 'PAID' || bill.status === 'VOID') {
        throw new BillingDomainError(400, `Bill is already ${bill.status.toLowerCase()}`);
      }
      if (bill.remainingAmount <= 0) {
        throw new BillingDomainError(400, 'No remaining balance due on this bill');
      }

      // Check if a PENDING cash payment already exists on this bill
      const pendingCash = bill.payments.find((p) => p.method === 'CASH' && p.status === 'PENDING');
      if (pendingCash) {
        targetPaymentId = pendingCash.id;
        targetBillId = bill.id;
        db.prepare(`
          UPDATE payments
          SET status = 'VERIFIED',
              verified_by_staff_id = ?,
              verification_note = ?,
              verified_at = ?,
              version = version + 1,
              updated_at = ?
          WHERE id = ?
        `).run(input.staffId, input.note.trim() || 'Cash received', now, now, targetPaymentId);
      } else {
        targetPaymentId = crypto.randomUUID();
        targetBillId = bill.id;
        const paymentNumber = generateSequentialCode(db, 'payments', 'payment_number', 'PAY');
        db.prepare(`
          INSERT INTO payments (
            id, payment_number, client_mutation_id, bill_id, method, amount, status,
            transaction_reference, submitted_by_customer_name, verified_by_staff_id,
            verification_note, verified_at, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'CASH', ?, 'VERIFIED', '', ?, ?, ?, ?, 1, ?, ?)
        `).run(
          targetPaymentId,
          paymentNumber,
          crypto.randomUUID(),
          bill.id,
          bill.remainingAmount,
          bill.customerName,
          input.staffId,
          input.note.trim() || 'Cash received',
          now,
          now,
          now
        );
      }
    } else {
      throw new BillingDomainError(400, 'Either paymentId or billId is required');
    }

    db.prepare(`
      INSERT INTO payment_verifications (
        id, payment_id, action, actor_type, actor_staff_id, note, created_at
      ) VALUES (?, ?, 'CASH_CONFIRMED', 'STAFF', ?, ?, ?)
    `).run(crypto.randomUUID(), targetPaymentId, input.staffId, input.note.trim() || 'Cash received', now);

    reconcileBillAndIssueReceipt(db, targetBillId, targetPaymentId, now);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const updatedBill = getBillById(db, targetBillId)!;
  const payment = updatedBill.payments.find((p) => p.id === targetPaymentId)!;

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'CASH_PAYMENT_CONFIRMED',
    entityType: 'payment',
    entityId: targetPaymentId,
    details: {
      paymentNumber: payment.paymentNumber,
      billNumber: updatedBill.billNumber,
      amount: payment.amount,
    },
  });

  notifyPaymentUpdated(db, io, payment, updatedBill);
  emitPaidOrdersUpdated(db, io, updatedBill);
  return { payment, bill: updatedBill };
}

function notifyPaymentUpdated(
  db: DatabaseSync,
  io: SocketIOServer,
  payment: PaymentRecord,
  bill: BillSummary
): void {
  io.to('role:OWNER').to('role:ADMIN').emit('payment:updated', { payment, bill });
  emitBillUpdateToAuthorized(db, io, bill);

  const sessions = new Set<string>(getOwningCustomerSessionIdsForBill(db, bill.id));
  if (bill.customerSessionId) sessions.add(bill.customerSessionId);
  for (const sid of sessions) {
    const canSeePrivatePayment = payment.submittedByCustomerSessionId === sid;
    if (canSeePrivatePayment && (payment.status === 'VERIFIED' || payment.status === 'REJECTED')) {
      createAndEmitNotification(db, io, {
        targetCustomerSessionId: sid,
        type: `PAYMENT_${payment.status}`,
        titleEn:
          payment.status === 'VERIFIED'
            ? `Payment Verified (${bill.billNumber})`
            : `Payment Rejected (${bill.billNumber})`,
        titleNe:
          payment.status === 'VERIFIED'
            ? `भुक्तानी प्रमाणित भयो (${bill.billNumber})`
            : `भुक्तानी अस्वीकृत भयो (${bill.billNumber})`,
        messageEn:
          payment.status === 'VERIFIED'
            ? `Rs. ${payment.amount.toFixed(2)} via ${payment.method} has been confirmed.`
            : payment.verificationNote || 'Your payment submission could not be verified.',
        messageNe:
          payment.status === 'VERIFIED'
            ? `रू. ${payment.amount.toFixed(2)} (${payment.method}) पुष्टि भयो।`
            : payment.verificationNote || 'तपाईंको भुक्तानी प्रमाणित हुन सकेन।',
        payload: {
          paymentId: payment.id,
          billId: bill.id,
          status: payment.status,
        },
        entityType: 'payment',
        entityId: payment.id,
        dedupKey: `pay_dec:${payment.id}:${payment.status}:${sid}`,
      });
    }
    io.to(`customer:${sid}`).emit('payment:updated', {
      payment: canSeePrivatePayment
        ? {
            id: payment.id,
            paymentNumber: payment.paymentNumber,
            billId: payment.billId,
            method: payment.method,
            amount: payment.amount,
            status: payment.status,
            verificationNote: payment.verificationNote,
            verifiedAt: payment.verifiedAt,
          }
        : null,
      bill: sanitizeBillForCustomer(bill, sid),
    });
  }
}

export function buildReceiptDocument(
  db: DatabaseSync,
  billId: string,
  overrideReceiptNumber?: string,
  overrideIssuedAt?: string
): ReceiptDocument | null {
  const existingReceipt = db
    .prepare('SELECT receipt_number, snapshot_json, issued_at FROM receipts WHERE bill_id = ? LIMIT 1')
    .get(billId) as { receipt_number: string; snapshot_json: string; issued_at: string } | undefined;

  if (existingReceipt && !overrideReceiptNumber) {
    try {
      return JSON.parse(existingReceipt.snapshot_json) as ReceiptDocument;
    } catch {
      // fall through to rebuild cleanly from persisted records
    }
  }

  const bill = getBillById(db, billId);
  if (!bill) return null;

  const settings = getRestaurantSettings(db);
  const items = bill.orders.flatMap((o) => o.items);
  const verifiedPayments = bill.payments.filter((p) => p.status === 'VERIFIED');
  const latestPayment = verifiedPayments[0] ?? bill.payments[0] ?? null;

  const uniqueMethods = Array.from(new Set(verifiedPayments.map((p) => p.method)));
  const paymentMethod: ReceiptDocument['paymentMethod'] =
    uniqueMethods.length > 1
      ? 'MIXED'
      : uniqueMethods.length === 1
        ? uniqueMethods[0]
        : latestPayment
          ? latestPayment.method
          : 'UNPAID';

  const paymentStatus: ReceiptDocument['paymentStatus'] =
    bill.status === 'PAID'
      ? 'VERIFIED'
      : latestPayment
        ? latestPayment.status
        : 'UNPAID';

  return {
    receiptNumber:
      overrideReceiptNumber ?? existingReceipt?.receipt_number ?? `PROFORMA-${bill.billNumber}`,
    issuedAt: overrideIssuedAt ?? existingReceipt?.issued_at ?? new Date().toISOString(),
    restaurant: {
      name: settings?.restaurantName ?? 'Restaurant',
      logoUrl: settings?.logoUrl ?? null,
      phone: settings?.phone ?? '',
      whatsapp: settings?.whatsapp ?? '',
      email: settings?.email ?? '',
      address: settings?.address ?? '',
      receiptHeader: settings?.receiptHeader ?? '',
      receiptFooter: settings?.receiptFooter ?? '',
    },
    billNumber: bill.billNumber,
    billType: bill.billType,
    tableNumber: bill.tableNumber,
    customerName: bill.customerName,
    orderNumbers: bill.orderNumbers,
    items,
    subtotal: bill.subtotal,
    discountAmount: bill.discountAmount,
    serviceChargePercent: bill.serviceChargePercent,
    serviceChargeAmount: bill.serviceChargeAmount,
    vatPercent: bill.vatPercent,
    vatAmount: bill.vatAmount,
    totalAmount: bill.totalAmount,
    paidAmount: bill.paidAmount,
    paymentMethod,
    paymentStatus,
    transactionReference: latestPayment?.transactionReference ?? '',
  };
}

export function getAdminPaymentSummary(db: DatabaseSync): AdminPaymentDashboardSummary {
  const payRows = db
    .prepare(`
      SELECT p.method, p.status, p.amount
      FROM payments p
      JOIN bills b ON b.id = p.bill_id
      WHERE b.status != 'VOID'
    `)
    .all() as Array<{ method: PaymentMethod; status: PaymentStatus; amount: number }>;

  const billRows = db
    .prepare("SELECT status FROM bills WHERE status != 'VOID'")
    .all() as Array<{ status: string }>;

  let totalReceivedMinor = 0;
  let pendingMinor = 0;
  let awaitingVerificationCount = 0;
  let verifiedCount = 0;
  let rejectedCount = 0;
  const breakdownMinor: Record<PaymentMethod, number> = {
    ESEWA: 0,
    KHALTI: 0,
    CASH: 0,
    BANK_TRANSFER: 0,
  };

  for (const p of payRows) {
    const m = toMinorUnits(Number(p.amount));
    if (p.status === 'VERIFIED') {
      totalReceivedMinor += m;
      verifiedCount += 1;
      breakdownMinor[p.method] = (breakdownMinor[p.method] ?? 0) + m;
    } else if (p.status === 'SUBMITTED_FOR_VERIFICATION') {
      pendingMinor += m;
      awaitingVerificationCount += 1;
    } else if (p.status === 'PENDING') {
      pendingMinor += m;
    } else if (p.status === 'REJECTED') {
      rejectedCount += 1;
    }
  }

  const paidBillsCount = billRows.filter((b) => b.status === 'PAID').length;
  const unpaidBillsCount = billRows.filter((b) => b.status !== 'PAID').length;

  return {
    totalPaymentsReceived: fromMinorUnits(totalReceivedMinor),
    pendingPaymentsAmount: fromMinorUnits(pendingMinor),
    awaitingVerificationCount,
    verifiedCount,
    rejectedCount,
    paidBillsCount,
    unpaidBillsCount,
    methodBreakdown: {
      ESEWA: fromMinorUnits(breakdownMinor.ESEWA),
      KHALTI: fromMinorUnits(breakdownMinor.KHALTI),
      CASH: fromMinorUnits(breakdownMinor.CASH),
      BANK_TRANSFER: fromMinorUnits(breakdownMinor.BANK_TRANSFER),
    },
  };
}

export function listAdminPayments(
  db: DatabaseSync,
  filters: {
    status?: string;
    method?: string;
    date?: string;
    tableNumber?: string;
    search?: string;
  } = {}
): PaymentRecord[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters.status) {
    clauses.push('p.status = ?');
    params.push(filters.status);
  }
  if (filters.method) {
    clauses.push('p.method = ?');
    params.push(filters.method);
  }
  if (filters.date) {
    try {
      const range = getBusinessDayUtcRange(filters.date);
      clauses.push('p.created_at >= ? AND p.created_at < ?');
      params.push(range.startUtcIso, range.endUtcIso);
    } catch (err) {
      if (err instanceof BusinessTimeError) {
        throw new BillingDomainError(400, err.message);
      }
      throw err;
    }
  }
  if (filters.tableNumber) {
    clauses.push('lower(t.table_number) = lower(?)');
    params.push(filters.tableNumber);
  }
  if (filters.search && filters.search.trim()) {
    const q = `%${filters.search.trim().toLowerCase()}%`;
    clauses.push(
      '(lower(p.payment_number) LIKE ? OR lower(b.bill_number) LIKE ? OR lower(p.transaction_reference) LIKE ? OR lower(p.submitted_by_customer_name) LIKE ?)'
    );
    params.push(q, q, q, q);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT
        p.*,
        b.bill_number,
        t.table_number,
        vs.full_name AS verified_by_staff_name
      FROM payments p
      JOIN bills b ON b.id = p.bill_id
      JOIN restaurant_tables t ON t.id = b.table_id
      LEFT JOIN staff vs ON vs.id = p.verified_by_staff_id
      ${whereSql}
      ORDER BY
        CASE WHEN p.status = 'SUBMITTED_FOR_VERIFICATION' THEN 0 WHEN p.status = 'PENDING' THEN 1 ELSE 2 END,
        p.created_at DESC
    `)
    .all(...params) as Array<Record<string, unknown>>;

  return rows.map(mapPaymentRow);
}

export function listPaymentVerifications(
  db: DatabaseSync,
  paymentId: string
): PaymentVerificationLog[] {
  const rows = db
    .prepare(`
      SELECT pv.*, s.full_name AS actor_staff_name
      FROM payment_verifications pv
      LEFT JOIN staff s ON s.id = pv.actor_staff_id
      WHERE pv.payment_id = ?
      ORDER BY pv.created_at ASC
    `)
    .all(paymentId) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    paymentId: String(r.payment_id),
    action: String(r.action) as PaymentVerificationLog['action'],
    actorType: String(r.actor_type) as PaymentVerificationLog['actorType'],
    actorStaffId: r.actor_staff_id ? String(r.actor_staff_id) : null,
    actorStaffName: r.actor_staff_name ? String(r.actor_staff_name) : null,
    note: String(r.note ?? ''),
    createdAt: String(r.created_at),
  }));
}

export function listAdminBills(db: DatabaseSync, status?: string): BillSummary[] {
  const rows = (
    status
      ? db
          .prepare("SELECT id FROM bills WHERE status = ? ORDER BY created_at DESC LIMIT 100")
          .all(status)
      : db
          .prepare("SELECT id FROM bills WHERE status != 'VOID' ORDER BY created_at DESC LIMIT 100")
          .all()
  ) as Array<{ id: string }>;

  return rows.map((r) => getBillById(db, r.id)).filter((b): b is BillSummary => b !== null);
}
