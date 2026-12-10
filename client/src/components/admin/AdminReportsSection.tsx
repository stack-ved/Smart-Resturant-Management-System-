import { useCallback, useEffect, useState } from 'react';
import type {
  FinancialAdjustmentRecord,
  FinancialReportSummary,
  PaymentMethod,
  ReportPeriodType,
} from '@rms/shared';
import {
  Banknote,
  Calendar,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Info,
  Receipt,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';
import { useNetwork } from '../../context/NetworkContext';

export function AdminReportsSection() {
  const { t } = useI18n();
  const { isOnline } = useNetwork();
  const todayStr = new Date().toISOString().slice(0, 10);

  const [period, setPeriod] = useState<ReportPeriodType>('DAILY');
  const [anchorDate, setAnchorDate] = useState(todayStr);
  const [startDate, setStartDate] = useState(todayStr);
  const [endDate, setEndDate] = useState(todayStr);
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [billStatus, setBillStatus] = useState<string>('');

  const [report, setReport] = useState<FinancialReportSummary | null>(null);
  const [adjustments, setAdjustments] = useState<FinancialAdjustmentRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [settlingId, setSettlingId] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ period });
      if (period === 'CUSTOM') {
        qs.set('startDate', startDate);
        qs.set('endDate', endDate);
      } else {
        qs.set('date', anchorDate);
      }
      if (paymentMethod) qs.set('paymentMethod', paymentMethod);
      if (billStatus) qs.set('billStatus', billStatus);

      const [repRes, adjRes] = await Promise.all([
        apiRequest<{ report: FinancialReportSummary }>(`/api/admin/reports/financial?${qs.toString()}`),
        apiRequest<{ adjustments: FinancialAdjustmentRecord[] }>('/api/admin/financial-adjustments'),
      ]);
      setReport(repRes.report);
      setAdjustments(adjRes.adjustments ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load financial reports');
    } finally {
      setLoading(false);
    }
  }, [anchorDate, billStatus, endDate, paymentMethod, period, startDate]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  async function handleSettleAdjustment(adjId: string) {
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    setSettlingId(adjId);
    try {
      await apiRequest(`/api/admin/financial-adjustments/${adjId}/settle`, {
        method: 'POST',
        body: JSON.stringify({ note: 'Marked settled by management' }),
      });
      await loadReports();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to settle adjustment');
    } finally {
      setSettlingId(null);
    }
  }

  return (
    <div className="space-y-6" data-testid="admin-reports-section">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-stone-900">
            {t.reportsSection.title}
          </h1>
          <p className="mt-1 text-xs text-stone-500">{t.reportsSection.subtitle}</p>
        </div>
      </div>

      {/* Period & Filter Controls */}
      <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'DAILY', label: t.reportsSection.daily },
              { id: 'WEEKLY', label: t.reportsSection.weekly },
              { id: 'MONTHLY', label: t.reportsSection.monthly },
              { id: 'YEARLY', label: t.reportsSection.yearly },
              { id: 'CUSTOM', label: t.reportsSection.custom },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPeriod(p.id)}
              data-testid={`report-period-${p.id}`}
              className={`rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                period === p.id
                  ? 'bg-[#1C1917] text-amber-100'
                  : 'border border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          {period === 'CUSTOM' ? (
            <>
              <div>
                <label className="block font-semibold text-stone-600">
                  {t.reportsSection.startDate}
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  data-testid="report-start-date"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-stone-600">
                  {t.reportsSection.endDate}
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  data-testid="report-end-date"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="block font-semibold text-stone-600">Reference Date</label>
              <input
                type="date"
                value={anchorDate}
                onChange={(e) => setAnchorDate(e.target.value)}
                data-testid="report-anchor-date"
                className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
              />
            </div>
          )}

          <div>
            <label className="block font-semibold text-stone-600">
              {t.reportsSection.paymentMethodFilter}
            </label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              data-testid="report-payment-method"
              className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
            >
              <option value="">{t.reportsSection.allMethods}</option>
              <option value="ESEWA">eSewa</option>
              <option value="KHALTI">Khalti</option>
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-stone-600">
              {t.reportsSection.billStatusFilter}
            </label>
            <select
              value={billStatus}
              onChange={(e) => setBillStatus(e.target.value)}
              data-testid="report-bill-status"
              className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
            >
              <option value="">{t.reportsSection.allStatuses}</option>
              <option value="PAID">Paid</option>
              <option value="PARTIALLY_PAID">Partially Paid</option>
              <option value="UNPAID">Unpaid</option>
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700">
          {error}
        </div>
      )}

      {loading || !report ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-2xl bg-white" />
          ))}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
            <span className="inline-flex items-center gap-1.5 font-semibold text-stone-800">
              <Calendar className="h-3.5 w-3.5 text-amber-700" />
              Range: {report.startDate} to {report.endDate}
            </span>
            <span>
              Paid Bills: {report.paidBillsCount} · Unpaid/Partial Bills: {report.unpaidBillsCount}
            </span>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                label: t.reportsSection.grossSales,
                value: `Rs. ${report.grossSales.toFixed(2)}`,
                icon: FileSpreadsheet,
                testId: 'metric-gross-sales',
              },
              {
                label: t.reportsSection.discounts,
                value: `Rs. ${report.discountsTotal.toFixed(2)}`,
                icon: Receipt,
                testId: 'metric-discounts',
              },
              {
                label: t.reportsSection.netSalesBeforeTax,
                value: `Rs. ${report.netSalesBeforeTax.toFixed(2)}`,
                icon: TrendingUp,
                testId: 'metric-net-sales',
              },
              {
                label: t.reportsSection.serviceChargesCollected,
                value: `Rs. ${report.serviceChargesCollected.toFixed(2)}`,
                icon: Banknote,
                testId: 'metric-service-charge',
              },
              {
                label: t.reportsSection.vatCollected,
                value: `Rs. ${report.vatCollected.toFixed(2)}`,
                icon: Banknote,
                testId: 'metric-vat',
              },
              {
                label: t.reportsSection.totalPaymentsReceived,
                value: `Rs. ${report.totalPaymentsReceived.toFixed(2)}`,
                icon: CheckCircle2,
                testId: 'metric-payments-received',
              },
              {
                label: t.reportsSection.pendingPayments,
                value: `Rs. ${report.pendingPaymentsAmount.toFixed(2)}`,
                icon: Clock,
                testId: 'metric-pending-payments',
              },
              {
                label: t.reportsSection.unpaidBills,
                value: `Rs. ${report.unpaidBillsAmount.toFixed(2)}`,
                icon: ShieldAlert,
                testId: 'metric-unpaid-bills',
              },
              {
                label: t.reportsSection.orderCount,
                value: String(report.orderCount),
                icon: Receipt,
                testId: 'metric-order-count',
              },
              {
                label: t.reportsSection.averageOrderValue,
                value: `Rs. ${report.averageOrderValue.toFixed(2)}`,
                icon: TrendingUp,
                testId: 'metric-aov',
              },
              {
                label: t.reportsSection.refundPending,
                value: `Rs. ${report.refundPendingTotal.toFixed(2)}`,
                icon: ShieldAlert,
                testId: 'metric-refund-pending',
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.testId}
                  data-testid={card.testId}
                  className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-semibold text-stone-500">{card.label}</p>
                    <Icon className="h-4 w-4 text-amber-700" />
                  </div>
                  <p className="mt-2.5 text-lg font-bold text-stone-900">{card.value}</p>
                </div>
              );
            })}
          </div>

          {/* Payment Method Breakdown */}
          <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs space-y-3">
            <h2 className="font-display text-lg font-bold text-stone-900">
              {t.reportsSection.methodBreakdown}
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {(['ESEWA', 'KHALTI', 'CASH', 'BANK_TRANSFER'] as PaymentMethod[]).map((m) => {
                const amount = report.paymentMethodBreakdown[m] ?? 0;
                const pct =
                  report.totalPaymentsReceived > 0
                    ? Math.round((amount / report.totalPaymentsReceived) * 100)
                    : 0;
                return (
                  <div key={m} className="rounded-xl border border-stone-100 bg-stone-50 p-3">
                    <div className="flex justify-between text-xs font-semibold text-stone-700">
                      <span>{m}</span>
                      <span>{pct}%</span>
                    </div>
                    <p className="mt-1 text-base font-bold text-stone-900">Rs. {amount.toFixed(2)}</p>
                    <div className="mt-2 h-1.5 rounded-full bg-stone-200 overflow-hidden">
                      <div className="h-full bg-amber-700" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Audit Integrity & Exclusion Note */}
          <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 text-xs text-stone-600 space-y-1.5">
            <div className="flex items-center gap-2 font-bold text-stone-800">
              <Info className="h-4 w-4 text-amber-700" />
              {t.reportsSection.timezoneNote}
            </div>
            <p>{report.timezoneRule}</p>
            <p className="text-[11px] text-stone-500">
              Excluded from sales & received revenue: {report.voidedBillsCount} VOID bill(s) (Rs.{' '}
              {report.voidedBillsExcludedAmount.toFixed(2)}), {report.rejectedPaymentsExcludedCount}{' '}
              REJECTED payment(s) (Rs. {report.rejectedPaymentsExcludedAmount.toFixed(2)}).
            </p>
          </div>

          {/* Pending & Historical Financial Adjustments */}
          {adjustments.length > 0 && (
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs space-y-3">
              <h2 className="font-display text-lg font-bold text-stone-900">
                Financial Adjustments & Refund Ledger
              </h2>
              <div className="divide-y divide-stone-100 text-xs">
                {adjustments.map((adj) => (
                  <div
                    key={adj.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div>
                      <p className="font-bold text-stone-900">
                        {adj.adjustmentNumber} · {adj.adjustmentType} · Rs. {adj.amount.toFixed(2)}
                      </p>
                      <p className="text-[11px] text-stone-600">{adj.note}</p>
                      <p className="text-[10px] text-stone-400">
                        {adj.billNumber ? `Bill ${adj.billNumber}` : ''}{' '}
                        {adj.orderNumber ? `· Order ${adj.orderNumber}` : ''} ·{' '}
                        {new Date(adj.createdAt).toLocaleString()}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${
                          adj.status === 'PENDING'
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {adj.status}
                      </span>
                      {adj.status === 'PENDING' && (
                        <button
                          type="button"
                          disabled={settlingId === adj.id}
                          onClick={() => handleSettleAdjustment(adj.id)}
                          data-testid={`settle-adjustment-${adj.id}`}
                          className="rounded-xl bg-[#1C1917] px-3 py-1.5 text-[11px] font-semibold text-amber-100 hover:bg-stone-800 disabled:opacity-50"
                        >
                          Mark Settled
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
