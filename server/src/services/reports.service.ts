import type { DatabaseSync } from 'node:sqlite';
import type { Server as SocketIOServer } from 'socket.io';
import {
  fromMinorUnits,
  toMinorUnits,
  type FinancialAdjustmentRecord,
  type FinancialAdjustmentType,
  type FinancialReportSummary,
  type PaymentMethod,
  type ReportPeriodType,
  type StaffRole,
} from '@rms/shared';
import { recordAuditLog } from './audit.service.js';
import {
  addDaysToBusinessDate,
  BusinessTimeError,
  formatTimestampAsBusinessDate,
  getBusinessDateDayOfWeek,
  getBusinessDayUtcRange,
  getCurrentBusinessDate,
  getDaysBetweenBusinessDates,
  parseBusinessDateStrict,
} from '../utils/businessTime.js';

export class ReportsDomainError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const REPORTING_TIMEZONE_RULE =
  'Nepal business dates (Asia/Kathmandu, UTC+05:45) using half-open [startUtc, endUtc) intervals over persisted UTC ISO-8601 timestamps. Verified payment inflows use verified_at (fallback created_at); bills and orders use created_at. VOID bills and unverified/rejected payments are strictly excluded from sales and received revenue.';

export function resolveReportBounds(input: {
  period: ReportPeriodType;
  date?: string;
  startDate?: string;
  endDate?: string;
}): { startDate: string; endDate: string } {
  try {
    const anchorStr = input.date ?? getCurrentBusinessDate();

    if (input.period === 'CUSTOM') {
      if (!input.startDate || !input.endDate) {
        throw new ReportsDomainError(400, 'startDate and endDate are required for CUSTOM period');
      }
      parseBusinessDateStrict(input.startDate);
      parseBusinessDateStrict(input.endDate);
      const diffDays = getDaysBetweenBusinessDates(input.startDate, input.endDate);
      if (diffDays < 0) {
        throw new ReportsDomainError(400, 'startDate cannot be after endDate');
      }
      if (diffDays > 3660) {
        throw new ReportsDomainError(400, 'Custom date range cannot exceed 10 years');
      }
      return { startDate: input.startDate, endDate: input.endDate };
    }

    const parsedAnchor = parseBusinessDateStrict(anchorStr);

    if (input.period === 'DAILY') {
      return { startDate: anchorStr, endDate: anchorStr };
    }

    if (input.period === 'WEEKLY') {
      // ISO calendar week (Monday through Sunday) containing anchor Nepal date
      const dayOfWeek = getBusinessDateDayOfWeek(anchorStr); // 0=Sun..6=Sat
      const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
      const mon = addDaysToBusinessDate(anchorStr, diffToMon);
      const sun = addDaysToBusinessDate(mon, 6);
      return { startDate: mon, endDate: sun };
    }

    if (input.period === 'MONTHLY') {
      const year = parsedAnchor.year;
      const month = parsedAnchor.month;
      const monthStr = String(month).padStart(2, '0');
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return {
        startDate: `${year}-${monthStr}-01`,
        endDate: `${year}-${monthStr}-${String(lastDay).padStart(2, '0')}`,
      };
    }

    // YEARLY
    return { startDate: `${parsedAnchor.year}-01-01`, endDate: `${parsedAnchor.year}-12-31` };
  } catch (err) {
    if (err instanceof BusinessTimeError) {
      throw new ReportsDomainError(400, err.message);
    }
    throw err;
  }
}

export function getFinancialReport(
  db: DatabaseSync,
  query: {
    period: ReportPeriodType;
    date?: string;
    startDate?: string;
    endDate?: string;
    paymentMethod?: PaymentMethod;
    billStatus?: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
  }
): FinancialReportSummary {
  const { startDate, endDate } = resolveReportBounds(query);
  const { startUtcIso, endUtcIso } = getBusinessDayUtcRange(startDate, endDate);

  // 1. Inspect bills in range (never join bill_orders or payments directly to avoid row multiplication)
  const billRows = db
    .prepare(`
      SELECT id, subtotal, discount_amount, service_charge_amount, vat_amount, total_amount, status, created_at
      FROM bills
      WHERE created_at >= ? AND created_at < ?
    `)
    .all(startUtcIso, endUtcIso) as Array<{
    id: string;
    subtotal: number;
    discount_amount: number;
    service_charge_amount: number;
    vat_amount: number;
    total_amount: number;
    status: string;
    created_at: string;
  }>;

  // Map verified paid amount per bill for unpaid remaining calculation
  const verifiedByBillRows = db
    .prepare(`
      SELECT bill_id, COALESCE(SUM(amount), 0) AS paid_sum
      FROM payments
      WHERE status = 'VERIFIED'
      GROUP BY bill_id
    `)
    .all() as Array<{ bill_id: string; paid_sum: number }>;

  const verifiedMinorByBill = new Map<string, number>();
  for (const r of verifiedByBillRows) {
    verifiedMinorByBill.set(r.bill_id, toMinorUnits(Number(r.paid_sum ?? 0)));
  }

  // If paymentMethod filter is applied, determine which bills have matching non-rejected payments of that method
  let methodMatchingBillIds: Set<string> | null = null;
  if (query.paymentMethod) {
    const matched = db
      .prepare(`
        SELECT DISTINCT bill_id
        FROM payments
        WHERE method = ? AND status NOT IN ('REJECTED', 'FAILED')
      `)
      .all(query.paymentMethod) as Array<{ bill_id: string }>;
    methodMatchingBillIds = new Set(matched.map((m) => m.bill_id));
  }

  let grossSalesMinor = 0;
  let discountsMinor = 0;
  let serviceChargesCollectedMinor = 0;
  let vatCollectedMinor = 0;
  let serviceChargesBilledMinor = 0;
  let vatBilledMinor = 0;
  let totalBilledSalesMinor = 0;
  let unpaidBillsMinor = 0;
  let unpaidBillsCount = 0;
  let paidBillsCount = 0;
  let voidedBillsCount = 0;
  let voidedBillsExcludedMinor = 0;

  const seriesMap = new Map<
    string,
    { grossSalesMinor: number; paymentsReceivedMinor: number; billCount: number }
  >();

  for (const b of billRows) {
    if (b.status === 'VOID') {
      voidedBillsCount += 1;
      voidedBillsExcludedMinor += toMinorUnits(Number(b.total_amount ?? 0));
      continue;
    }

    if (query.billStatus && b.status !== query.billStatus) {
      continue;
    }
    if (methodMatchingBillIds && !methodMatchingBillIds.has(b.id)) {
      continue;
    }

    const subM = toMinorUnits(Number(b.subtotal ?? 0));
    const discM = toMinorUnits(Number(b.discount_amount ?? 0));
    const scM = toMinorUnits(Number(b.service_charge_amount ?? 0));
    const vatM = toMinorUnits(Number(b.vat_amount ?? 0));
    const totM = toMinorUnits(Number(b.total_amount ?? 0));

    grossSalesMinor += subM;
    discountsMinor += discM;
    serviceChargesBilledMinor += scM;
    vatBilledMinor += vatM;
    totalBilledSalesMinor += totM;

    if (b.status === 'PAID') {
      paidBillsCount += 1;
      serviceChargesCollectedMinor += scM;
      vatCollectedMinor += vatM;
    } else {
      unpaidBillsCount += 1;
      const paidOnBillM = verifiedMinorByBill.get(b.id) ?? 0;
      unpaidBillsMinor += Math.max(0, totM - paidOnBillM);
    }

    const dayKey = formatTimestampAsBusinessDate(b.created_at);
    const existingDay = seriesMap.get(dayKey) ?? {
      grossSalesMinor: 0,
      paymentsReceivedMinor: 0,
      billCount: 0,
    };
    existingDay.grossSalesMinor += subM;
    existingDay.billCount += 1;
    seriesMap.set(dayKey, existingDay);
  }

  // 2. Inspect payments joined ONLY to bills (1:1) to strictly enforce non-VOID & status rules
  const paymentClauses: string[] = [
    "b.status != 'VOID'",
    "((p.status = 'VERIFIED' AND COALESCE(p.verified_at, p.created_at) >= ? AND COALESCE(p.verified_at, p.created_at) < ?) OR (p.status != 'VERIFIED' AND p.created_at >= ? AND p.created_at < ?))",
  ];
  const paymentParams: Array<string> = [startUtcIso, endUtcIso, startUtcIso, endUtcIso];

  if (query.paymentMethod) {
    paymentClauses.push('p.method = ?');
    paymentParams.push(query.paymentMethod);
  }
  if (query.billStatus) {
    paymentClauses.push('b.status = ?');
    paymentParams.push(query.billStatus);
  }

  const payRows = db
    .prepare(`
      SELECT p.method, p.amount, p.status, COALESCE(p.verified_at, p.created_at) AS eff_date
      FROM payments p
      JOIN bills b ON b.id = p.bill_id
      WHERE ${paymentClauses.join(' AND ')}
    `)
    .all(...paymentParams) as Array<{
    method: PaymentMethod;
    amount: number;
    status: string;
    eff_date: string;
  }>;

  let totalPaymentsReceivedMinor = 0;
  let pendingPaymentsMinor = 0;
  let rejectedPaymentsExcludedCount = 0;
  let rejectedPaymentsExcludedMinor = 0;

  const breakdownMinor: Record<PaymentMethod, number> = {
    ESEWA: 0,
    KHALTI: 0,
    CASH: 0,
    BANK_TRANSFER: 0,
  };

  for (const p of payRows) {
    const m = toMinorUnits(Number(p.amount ?? 0));
    if (p.status === 'VERIFIED') {
      totalPaymentsReceivedMinor += m;
      breakdownMinor[p.method] = (breakdownMinor[p.method] ?? 0) + m;

      const dayKey = formatTimestampAsBusinessDate(p.eff_date);
      const existingDay = seriesMap.get(dayKey) ?? {
        grossSalesMinor: 0,
        paymentsReceivedMinor: 0,
        billCount: 0,
      };
      existingDay.paymentsReceivedMinor += m;
      seriesMap.set(dayKey, existingDay);
    } else if (p.status === 'PENDING' || p.status === 'SUBMITTED_FOR_VERIFICATION') {
      pendingPaymentsMinor += m;
    } else if (p.status === 'REJECTED') {
      rejectedPaymentsExcludedCount += 1;
      rejectedPaymentsExcludedMinor += m;
    }
  }

  // 3. Order count (exclude CANCELLED, REJECTED, and orders linked solely to VOID bills)
  const orderRow = db
    .prepare(`
      SELECT COUNT(*) AS cnt
      FROM orders o
      WHERE o.status NOT IN ('CANCELLED', 'REJECTED')
        AND o.created_at >= ? AND o.created_at < ?
        AND (
          NOT EXISTS (SELECT 1 FROM bill_orders bo WHERE bo.order_id = o.id)
          OR EXISTS (
            SELECT 1 FROM bill_orders bo
            JOIN bills b ON b.id = bo.bill_id
            WHERE bo.order_id = o.id AND b.status != 'VOID'
          )
        )
    `)
    .get(startUtcIso, endUtcIso) as { cnt: number };

  const orderCount = Number(orderRow.cnt ?? 0);
  const netSalesBeforeTaxMinor = Math.max(0, grossSalesMinor - discountsMinor);
  const averageOrderValueMinor =
    orderCount > 0 ? Math.round(totalBilledSalesMinor / orderCount) : 0;

  // 4. Financial adjustments (pending refunds / additional due)
  const adjRows = db
    .prepare(`
      SELECT adjustment_type, COALESCE(SUM(amount), 0) AS amt_sum
      FROM financial_adjustments
      WHERE status = 'PENDING' AND created_at >= ? AND created_at < ?
      GROUP BY adjustment_type
    `)
    .all(startUtcIso, endUtcIso) as Array<{ adjustment_type: FinancialAdjustmentType; amt_sum: number }>;

  let refundPendingTotal = 0;
  let additionalPaymentDueTotal = 0;
  for (const a of adjRows) {
    if (a.adjustment_type === 'REFUND_PENDING') {
      refundPendingTotal = fromMinorUnits(toMinorUnits(Number(a.amt_sum ?? 0)));
    } else if (a.adjustment_type === 'ADDITIONAL_PAYMENT_DUE') {
      additionalPaymentDueTotal = fromMinorUnits(toMinorUnits(Number(a.amt_sum ?? 0)));
    }
  }

  const dailySeries = Array.from(seriesMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, val]) => ({
      date,
      grossSales: fromMinorUnits(val.grossSalesMinor),
      paymentsReceived: fromMinorUnits(val.paymentsReceivedMinor),
      billCount: val.billCount,
    }));

  return {
    period: query.period,
    startDate,
    endDate,
    timezoneRule: REPORTING_TIMEZONE_RULE,
    filters: {
      paymentMethod: query.paymentMethod ?? null,
      billStatus: query.billStatus ?? null,
    },
    grossSales: fromMinorUnits(grossSalesMinor),
    discountsTotal: fromMinorUnits(discountsMinor),
    netSalesBeforeTax: fromMinorUnits(netSalesBeforeTaxMinor),
    serviceChargesCollected: fromMinorUnits(serviceChargesCollectedMinor),
    vatCollected: fromMinorUnits(vatCollectedMinor),
    serviceChargesBilled: fromMinorUnits(serviceChargesBilledMinor),
    vatBilled: fromMinorUnits(vatBilledMinor),
    totalBilledSales: fromMinorUnits(totalBilledSalesMinor),
    totalPaymentsReceived: fromMinorUnits(totalPaymentsReceivedMinor),
    pendingPaymentsAmount: fromMinorUnits(pendingPaymentsMinor),
    unpaidBillsAmount: fromMinorUnits(unpaidBillsMinor),
    unpaidBillsCount,
    paidBillsCount,
    voidedBillsCount,
    voidedBillsExcludedAmount: fromMinorUnits(voidedBillsExcludedMinor),
    rejectedPaymentsExcludedCount,
    rejectedPaymentsExcludedAmount: fromMinorUnits(rejectedPaymentsExcludedMinor),
    refundPendingTotal,
    additionalPaymentDueTotal,
    orderCount,
    averageOrderValue: fromMinorUnits(averageOrderValueMinor),
    paymentMethodBreakdown: {
      ESEWA: fromMinorUnits(breakdownMinor.ESEWA),
      KHALTI: fromMinorUnits(breakdownMinor.KHALTI),
      CASH: fromMinorUnits(breakdownMinor.CASH),
      BANK_TRANSFER: fromMinorUnits(breakdownMinor.BANK_TRANSFER),
    },
    dailySeries,
  };
}

export function mapFinancialAdjustmentRow(r: Record<string, unknown>): FinancialAdjustmentRecord {
  return {
    id: String(r.id),
    adjustmentNumber: String(r.adjustment_number),
    billId: r.bill_id ? String(r.bill_id) : null,
    billNumber: r.bill_number ? String(r.bill_number) : null,
    orderId: r.order_id ? String(r.order_id) : null,
    orderNumber: r.order_number ? String(r.order_number) : null,
    requestId: r.request_id ? String(r.request_id) : null,
    adjustmentType: String(r.adjustment_type) as FinancialAdjustmentType,
    amount: Number(r.amount ?? 0),
    previousTotal: Number(r.previous_total ?? 0),
    newTotal: Number(r.new_total ?? 0),
    verifiedPaidAmount: Number(r.verified_paid_amount ?? 0),
    status: String(r.status) as FinancialAdjustmentRecord['status'],
    note: String(r.note ?? ''),
    createdByStaffId: r.created_by_staff_id ? String(r.created_by_staff_id) : null,
    createdByStaffName: r.created_by_staff_name ? String(r.created_by_staff_name) : null,
    settledByStaffId: r.settled_by_staff_id ? String(r.settled_by_staff_id) : null,
    settledByStaffName: r.settled_by_staff_name ? String(r.settled_by_staff_name) : null,
    createdAt: String(r.created_at),
    settledAt: r.settled_at ? String(r.settled_at) : null,
  };
}

export function listFinancialAdjustments(
  db: DatabaseSync,
  status?: 'PENDING' | 'SETTLED' | 'CLOSED'
): FinancialAdjustmentRecord[] {
  const rows = (
    status
      ? db
          .prepare(`
            SELECT fa.*, b.bill_number, o.order_number,
                   cs.full_name AS created_by_staff_name,
                   ss.full_name AS settled_by_staff_name
            FROM financial_adjustments fa
            LEFT JOIN bills b ON b.id = fa.bill_id
            LEFT JOIN orders o ON o.id = fa.order_id
            LEFT JOIN staff cs ON cs.id = fa.created_by_staff_id
            LEFT JOIN staff ss ON ss.id = fa.settled_by_staff_id
            WHERE fa.status = ?
            ORDER BY fa.created_at DESC
            LIMIT 100
          `)
          .all(status)
      : db
          .prepare(`
            SELECT fa.*, b.bill_number, o.order_number,
                   cs.full_name AS created_by_staff_name,
                   ss.full_name AS settled_by_staff_name
            FROM financial_adjustments fa
            LEFT JOIN bills b ON b.id = fa.bill_id
            LEFT JOIN orders o ON o.id = fa.order_id
            LEFT JOIN staff cs ON cs.id = fa.created_by_staff_id
            LEFT JOIN staff ss ON ss.id = fa.settled_by_staff_id
            ORDER BY CASE WHEN fa.status = 'PENDING' THEN 0 ELSE 1 END, fa.created_at DESC
            LIMIT 100
          `)
          .all()
  ) as Array<Record<string, unknown>>;

  return rows.map(mapFinancialAdjustmentRow);
}

export function settleFinancialAdjustment(
  db: DatabaseSync,
  io: SocketIOServer,
  input: {
    adjustmentId: string;
    note?: string;
    staffId: string;
    staffRole: StaffRole;
  }
): FinancialAdjustmentRecord {
  const existing = db
    .prepare('SELECT * FROM financial_adjustments WHERE id = ? LIMIT 1')
    .get(input.adjustmentId) as Record<string, unknown> | undefined;

  if (!existing) {
    throw new ReportsDomainError(404, 'Financial adjustment record not found');
  }
  if (existing.status !== 'PENDING') {
    throw new ReportsDomainError(409, `Adjustment is already ${String(existing.status).toLowerCase()}`);
  }

  const now = new Date().toISOString();
  const nextNote = input.note?.trim()
    ? `${String(existing.note ?? '')} | Settled: ${input.note.trim()}`.trim()
    : String(existing.note ?? '');

  db.prepare(`
    UPDATE financial_adjustments
    SET status = 'SETTLED', settled_by_staff_id = ?, settled_at = ?, note = ?
    WHERE id = ? AND status = 'PENDING'
  `).run(input.staffId, now, nextNote, input.adjustmentId);

  const row = db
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
    .get(input.adjustmentId) as Record<string, unknown>;

  const record = mapFinancialAdjustmentRow(row);

  recordAuditLog(db, {
    actorStaffId: input.staffId,
    actorRole: input.staffRole,
    action: 'FINANCIAL_ADJUSTMENT_SETTLED',
    entityType: 'financial_adjustment',
    entityId: input.adjustmentId,
    details: {
      adjustmentNumber: record.adjustmentNumber,
      adjustmentType: record.adjustmentType,
      amount: record.amount,
    },
  });

  io.to('role:OWNER').to('role:ADMIN').emit('financial-adjustment:updated', record);
  return record;
}
