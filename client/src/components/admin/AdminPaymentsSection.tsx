import React, { useCallback, useEffect, useState } from 'react';
import type {
  AdminPaymentDashboardSummary,
  BillSummary,
  DiscountType,
  PaymentMethod,
  PaymentMethodConfig,
  PaymentRecord,
  PaymentVerificationLog,
  ReceiptDocument,
  RestaurantTable,
  StaffOrder,
} from '@rms/shared';
import {
  Banknote,
  CheckCircle2,
  Eye,
  FileText,
  ImagePlus,
  Layers,
  Percent,
  Receipt,
  Settings2,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';
import { useNetwork } from '../../context/NetworkContext';
import { ReceiptModal } from '../billing/ReceiptModal';

export function AdminPaymentsSection() {
  const { t } = useI18n();
  const { isOnline } = useNetwork();
  const [subTab, setSubTab] = useState<'queue' | 'bills' | 'config'>('queue');

  const [summary, setSummary] = useState<AdminPaymentDashboardSummary | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [bills, setBills] = useState<BillSummary[]>([]);
  const [configs, setConfigs] = useState<PaymentMethodConfig[]>([]);
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [allOrders, setAllOrders] = useState<StaffOrder[]>([]);

  const [statusFilter, setStatusFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [search, setSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Reject payment dialog
  const [rejectTarget, setRejectTarget] = useState<PaymentRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Evidence / Verification Log modal
  const [inspectPayment, setInspectPayment] = useState<PaymentRecord | null>(null);
  const [verifLogs, setVerifLogs] = useState<PaymentVerificationLog[]>([]);

  // Combine bill modal
  const [showCombine, setShowCombine] = useState(false);
  const [combineTableId, setCombineTableId] = useState('');
  const [combineOrderIds, setCombineOrderIds] = useState<string[]>([]);

  // Discount modal
  const [discountBill, setDiscountBill] = useState<BillSummary | null>(null);
  const [discountType, setDiscountType] = useState<DiscountType>('PERCENTAGE');
  const [discountValue, setDiscountValue] = useState('');
  const [discountReason, setDiscountReason] = useState('');

  // Receipt modal
  const [activeReceipt, setActiveReceipt] = useState<ReceiptDocument | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (methodFilter) params.set('method', methodFilter);
      if (search.trim()) params.set('search', search.trim());

      const [sumRes, payRes, billRes, cfgRes, tblRes, ordRes] = await Promise.all([
        apiRequest<AdminPaymentDashboardSummary>('/api/admin/payments/summary'),
        apiRequest<{ payments: PaymentRecord[] }>(`/api/admin/payments?${params.toString()}`),
        apiRequest<{ bills: BillSummary[] }>('/api/admin/bills'),
        apiRequest<{ configs: PaymentMethodConfig[] }>('/api/admin/payment-configs'),
        apiRequest<{ tables: RestaurantTable[] }>('/api/admin/tables'),
        apiRequest<{ orders: StaffOrder[] }>('/api/admin/orders'),
      ]);
      setSummary(sumRes);
      setPayments(payRes.payments);
      setBills(billRes.bills);
      setConfigs(cfgRes.configs);
      setTables(tblRes.tables);
      setAllOrders(ordRes.orders);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load payment data');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, methodFilter, search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleVerify(paymentId: string, decision: 'APPROVE' | 'REJECT', note: string) {
    setError(null);
    setFeedback(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    try {
      await apiRequest(`/api/admin/payments/${paymentId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision, note }),
      });
      setRejectTarget(null);
      setRejectReason('');
      setFeedback(decision === 'APPROVE' ? 'Payment approved & receipt issued' : 'Payment rejected');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed');
    }
  }

  async function handleConfirmCashPayment(paymentId: string) {
    setError(null);
    setFeedback(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    try {
      await apiRequest(`/api/admin/payments/${paymentId}/confirm-cash`, {
        method: 'POST',
        body: JSON.stringify({ note: 'Cash received at counter/table' }),
      });
      setFeedback('Cash receipt confirmed & receipt issued');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cash confirmation failed');
    }
  }

  async function handleConfirmBillCash(billId: string) {
    setError(null);
    setFeedback(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    try {
      await apiRequest(`/api/admin/bills/${billId}/confirm-cash`, {
        method: 'POST',
        body: JSON.stringify({ note: 'Cash received' }),
      });
      setFeedback('Bill settled in cash & receipt issued');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Cash settlement failed');
    }
  }

  async function handleInspect(payment: PaymentRecord) {
    setInspectPayment(payment);
    try {
      const res = await apiRequest<{ verifications: PaymentVerificationLog[] }>(
        `/api/admin/payments/${payment.id}/verifications`
      );
      setVerifLogs(res.verifications);
    } catch {
      setVerifLogs([]);
    }
  }

  async function handleCombineBill(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    try {
      const res = await apiRequest<{ bill: BillSummary }>('/api/admin/bills/combined', {
        method: 'POST',
        body: JSON.stringify({ tableId: combineTableId, orderIds: combineOrderIds }),
      });
      setShowCombine(false);
      setCombineOrderIds([]);
      setFeedback(`Combined bill ${res.bill.billNumber} created`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create combined bill');
    }
  }

  async function handleApplyDiscount(e: React.FormEvent) {
    e.preventDefault();
    if (!discountBill) return;
    setError(null);
    setFeedback(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    try {
      await apiRequest(`/api/admin/bills/${discountBill.id}/discount`, {
        method: 'POST',
        body: JSON.stringify({
          discountType,
          value: Number(discountValue),
          reason: discountReason.trim(),
        }),
      });
      setDiscountBill(null);
      setDiscountValue('');
      setDiscountReason('');
      setFeedback('Discount applied and logged');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to apply discount');
    }
  }

  async function handleOpenReceipt(billId: string) {
    try {
      const res = await apiRequest<{ receipt: ReceiptDocument }>(`/api/admin/receipts/${billId}`);
      setActiveReceipt(res.receipt);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load receipt');
    }
  }

  async function handleSaveConfig(cfg: PaymentMethodConfig) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/payment-configs/${cfg.method}`, {
        method: 'PUT',
        body: JSON.stringify({
          isEnabled: cfg.isEnabled,
          displayNameEn: cfg.displayNameEn,
          displayNameNe: cfg.displayNameNe,
          accountName: cfg.accountName,
          accountNumber: cfg.accountNumber,
          bankName: cfg.bankName,
          qrImageUrl: cfg.qrImageUrl,
          instructionsEn: cfg.instructionsEn,
          instructionsNe: cfg.instructionsNe,
        }),
      });
      setFeedback(`${cfg.displayNameEn} configuration saved`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update config');
    }
  }

  async function handleUploadMethodQr(method: PaymentMethod, file: File) {
    setError(null);
    try {
      const fd = new FormData();
      fd.append('qrImage', file);
      await apiRequest(`/api/admin/payment-configs/${method}/qr`, { method: 'POST', body: fd });
      setFeedback(`Updated QR image for ${method}`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'QR upload failed');
    }
  }

  // Orders eligible for combining at selected table (not rejected/cancelled & not already in active bill)
  const billedOrderIds = new Set(bills.flatMap((b) => b.orderIds));
  const combineEligibleOrders = allOrders.filter(
    (o) =>
      o.tableId === combineTableId &&
      o.status !== 'REJECTED' &&
      o.status !== 'CANCELLED' &&
      !billedOrderIds.has(o.id)
  );

  return (
    <div className="space-y-6">
      {!isOnline && (
        <div
          data-testid="payments-offline-financial-guard"
          className="rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-900"
        >
          {t.offlineSync.financialBlockedOffline}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.payments} &amp; Billing</h2>
          <p className="text-xs text-stone-500">
            Verify eSewa/Khalti/Bank submissions, confirm cash receipts, combine table bills, apply discounts, and configure payment channels.
          </p>
        </div>

        <div className="flex gap-1 rounded-xl border border-stone-200 bg-white p-1">
          {[
            { id: 'queue' as const, label: t.billing.verificationQueue },
            { id: 'bills' as const, label: 'Bills & Discounts' },
            { id: 'config' as const, label: t.billing.paymentMethodsConfig },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              data-testid={`payments-tab-${tab.id}`}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                subTab === tab.id ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600 hover:bg-stone-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {summary && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs text-stone-500">Total Payments Received</p>
            <p className="mt-1 text-xl font-bold text-emerald-800">
              Rs. {summary.totalPaymentsReceived.toFixed(2)}
            </p>
            <p className="mt-1 text-[11px] text-stone-500">
              eSewa: {summary.methodBreakdown.ESEWA} · Khalti: {summary.methodBreakdown.KHALTI} · Cash: {summary.methodBreakdown.CASH}
            </p>
          </div>
          <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-4">
            <p className="text-xs text-amber-900">Awaiting Verification</p>
            <p className="mt-1 text-xl font-bold text-amber-950">
              {summary.awaitingVerificationCount} ({`Rs. ${summary.pendingPaymentsAmount.toFixed(2)}`})
            </p>
          </div>
          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs text-stone-500">Verified / Rejected</p>
            <p className="mt-1 text-xl font-bold text-stone-900">
              {summary.verifiedCount} / {summary.rejectedCount}
            </p>
          </div>
          <div className="rounded-2xl border border-stone-200 bg-white p-4">
            <p className="text-xs text-stone-500">Paid / Unpaid Bills</p>
            <p className="mt-1 text-xl font-bold text-stone-900">
              {summary.paidBillsCount} / {summary.unpaidBillsCount}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-700">
          {feedback}
        </div>
      )}

      {rejectTarget && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleVerify(rejectTarget.id, 'REJECT', rejectReason);
          }}
          className="rounded-2xl border border-rose-300 bg-rose-50 p-4 space-y-3"
        >
          <p className="text-xs font-bold text-rose-900">
            Reject {rejectTarget.paymentNumber} ({rejectTarget.method} · Rs. {rejectTarget.amount})
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              required
              minLength={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Reason for rejecting payment..."
              data-testid="reject-payment-reason"
              className="flex-1 rounded-xl border border-rose-300 bg-white px-3 py-2 text-xs"
            />
            <button
              type="submit"
              data-testid="confirm-reject-payment-btn"
              className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white"
            >
              {t.billing.reject}
            </button>
            <button
              type="button"
              onClick={() => setRejectTarget(null)}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold"
            >
              {t.cancel}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-8 text-sm text-stone-500">
          Loading billing data...
        </div>
      ) : subTab === 'queue' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ref, bill #, customer..."
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs sm:w-64"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
            >
              <option value="">All Statuses</option>
              <option value="SUBMITTED_FOR_VERIFICATION">Awaiting Verification</option>
              <option value="PENDING">Pending Cash</option>
              <option value="VERIFIED">Verified</option>
              <option value="REJECTED">Rejected</option>
            </select>
            <select
              value={methodFilter}
              onChange={(e) => setMethodFilter(e.target.value)}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
            >
              <option value="">All Methods</option>
              <option value="ESEWA">eSewa</option>
              <option value="KHALTI">Khalti</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CASH">Cash</option>
            </select>
          </div>

          {payments.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
              No payment submissions match your filter.
            </div>
          ) : (
            <div className="space-y-3">
              {payments.map((p) => (
                <div
                  key={p.id}
                  data-testid={`admin-payment-${p.paymentNumber}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-stone-900 text-sm">{p.paymentNumber}</span>
                      <span className="rounded-lg bg-stone-100 px-2 py-0.5 text-[11px] font-bold text-stone-800">
                        {p.method}
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          p.status === 'VERIFIED'
                            ? 'bg-emerald-50 text-emerald-700'
                            : p.status === 'REJECTED'
                              ? 'bg-rose-50 text-rose-700'
                              : 'bg-amber-50 text-amber-900'
                        }`}
                      >
                        {p.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-stone-600">
                      Bill: {p.billNumber} · Table {p.tableNumber} · {p.submittedByCustomerName} ·{' '}
                      <strong>Rs. {p.amount.toFixed(2)}</strong>
                    </p>
                    {p.transactionReference && (
                      <p className="text-xs font-medium text-amber-900">
                        Ref: {p.transactionReference}
                      </p>
                    )}
                    {p.verificationNote && (
                      <p className="text-[11px] text-stone-500">Note: {p.verificationNote}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleInspect(p)}
                      className="inline-flex items-center gap-1 rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-700"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Details
                    </button>

                    {p.status === 'SUBMITTED_FOR_VERIFICATION' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleVerify(p.id, 'APPROVE', 'Verified against statement')}
                          data-testid={`approve-payment-${p.paymentNumber}`}
                          className="inline-flex items-center gap-1 rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {t.billing.approve}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectTarget(p);
                            setRejectReason('');
                          }}
                          data-testid={`reject-payment-${p.paymentNumber}`}
                          className="inline-flex items-center gap-1 rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          {t.billing.reject}
                        </button>
                      </>
                    )}

                    {p.method === 'CASH' && p.status === 'PENDING' && (
                      <button
                        type="button"
                        onClick={() => handleConfirmCashPayment(p.id)}
                        data-testid={`confirm-cash-${p.paymentNumber}`}
                        className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-semibold text-amber-100"
                      >
                        <Banknote className="h-3.5 w-3.5" />
                        {t.billing.confirmCash}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : subTab === 'bills' ? (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => {
                setShowCombine((v) => !v);
                setCombineTableId(tables[0]?.id ?? '');
                setCombineOrderIds([]);
              }}
              data-testid="open-combine-bill-btn"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
            >
              <Layers className="h-4 w-4" />
              Create Combined Table Bill
            </button>
          </div>

          {showCombine && (
            <form
              onSubmit={handleCombineBill}
              className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-stone-900">Combine Table Orders Into One Bill</h3>
              <select
                value={combineTableId}
                onChange={(e) => {
                  setCombineTableId(e.target.value);
                  setCombineOrderIds([]);
                }}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm sm:w-64"
              >
                {tables.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    Table {tb.tableNumber}
                  </option>
                ))}
              </select>

              {combineEligibleOrders.length === 0 ? (
                <p className="text-xs text-stone-500">No unbilled orders found on this table.</p>
              ) : (
                <div className="space-y-1.5">
                  {combineEligibleOrders.map((ord) => {
                    const checked = combineOrderIds.includes(ord.id);
                    return (
                      <label
                        key={ord.id}
                        className="flex items-center justify-between rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setCombineOrderIds((prev) =>
                                checked ? prev.filter((id) => id !== ord.id) : [...prev, ord.id]
                              )
                            }
                          />
                          <strong>{ord.orderNumber}</strong> · {ord.customerName} ({ord.status})
                        </span>
                        <span className="font-bold">Rs. {ord.totalAmount.toFixed(2)}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCombine(false)}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={combineOrderIds.length === 0}
                  className="rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-semibold text-amber-100 disabled:opacity-40"
                >
                  Create Combined Bill
                </button>
              </div>
            </form>
          )}

          {discountBill && (
            <form
              onSubmit={handleApplyDiscount}
              className="rounded-2xl border border-emerald-300 bg-emerald-50/50 p-4 space-y-3"
            >
              <h3 className="text-xs font-bold text-stone-900">
                {t.billing.applyDiscount} to {discountBill.billNumber} (Subtotal: Rs. {discountBill.subtotal.toFixed(2)})
              </h3>
              <div className="grid gap-2 sm:grid-cols-3">
                <select
                  value={discountType}
                  onChange={(e) => setDiscountType(e.target.value as DiscountType)}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="PERCENTAGE">Percentage (%)</option>
                  <option value="FIXED">Fixed Amount (Rs.)</option>
                </select>
                <input
                  type="number"
                  min={0.01}
                  step="0.01"
                  required
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  placeholder="Value"
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  required
                  value={discountReason}
                  onChange={(e) => setDiscountReason(e.target.value)}
                  placeholder="Reason (required)"
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDiscountBill(null)}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  className="rounded-xl bg-emerald-700 px-4 py-1.5 text-xs font-semibold text-white"
                >
                  {t.billing.applyDiscount}
                </button>
              </div>
            </form>
          )}

          <div className="space-y-3">
            {bills.map((b) => (
              <div
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-stone-900 text-sm">{b.billNumber}</span>
                    <span className="rounded-lg bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700">
                      {b.billType}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        b.status === 'PAID'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-900'
                      }`}
                    >
                      {b.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-stone-600">
                    Table {b.tableNumber} · {b.customerName} · Orders: {b.orderNumbers.join(', ')}
                  </p>
                  <p className="text-xs font-bold text-stone-900">
                    Total: Rs. {b.totalAmount.toFixed(2)} (Paid: Rs. {b.paidAmount.toFixed(2)})
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  {b.status !== 'PAID' && (
                    <>
                      <button
                        type="button"
                        onClick={() => setDiscountBill(b)}
                        className="inline-flex items-center gap-1 rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-700"
                      >
                        <Percent className="h-3.5 w-3.5" />
                        Discount
                      </button>
                      <button
                        type="button"
                        onClick={() => handleConfirmBillCash(b.id)}
                        className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-semibold text-amber-100"
                      >
                        <Banknote className="h-3.5 w-3.5" />
                        Settle Cash
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => handleOpenReceipt(b.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-700"
                  >
                    <Receipt className="h-3.5 w-3.5" />
                    Receipt
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {configs.map((cfg) => (
            <div
              key={cfg.method}
              className="rounded-2xl border border-stone-200 bg-white p-5 shadow-2xs space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Settings2 className="h-4 w-4 text-amber-700" />
                  <h3 className="font-bold text-stone-900">{cfg.displayNameEn}</h3>
                </div>
                <label className="flex items-center gap-1.5 text-xs font-semibold">
                  <input
                    type="checkbox"
                    checked={cfg.isEnabled}
                    onChange={(e) =>
                      setConfigs((prev) =>
                        prev.map((c) =>
                          c.method === cfg.method ? { ...c, isEnabled: e.target.checked } : c
                        )
                      )
                    }
                    className="h-4 w-4 accent-amber-700"
                  />
                  Enabled
                </label>
              </div>

              {cfg.method !== 'CASH' && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    placeholder="Account Name"
                    value={cfg.accountName}
                    onChange={(e) =>
                      setConfigs((prev) =>
                        prev.map((c) =>
                          c.method === cfg.method ? { ...c, accountName: e.target.value } : c
                        )
                      )
                    }
                    className="rounded-xl border border-stone-300 px-3 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    placeholder="Account / ID / Phone"
                    value={cfg.accountNumber}
                    onChange={(e) =>
                      setConfigs((prev) =>
                        prev.map((c) =>
                          c.method === cfg.method ? { ...c, accountNumber: e.target.value } : c
                        )
                      )
                    }
                    className="rounded-xl border border-stone-300 px-3 py-1.5 text-xs"
                  />
                  {cfg.method === 'BANK_TRANSFER' && (
                    <input
                      type="text"
                      placeholder="Bank Name"
                      value={cfg.bankName}
                      onChange={(e) =>
                        setConfigs((prev) =>
                          prev.map((c) =>
                            c.method === cfg.method ? { ...c, bankName: e.target.value } : c
                          )
                        )
                      }
                      className="rounded-xl border border-stone-300 px-3 py-1.5 text-xs sm:col-span-2"
                    />
                  )}
                </div>
              )}

              <textarea
                rows={2}
                placeholder="Instructions (English)"
                value={cfg.instructionsEn}
                onChange={(e) =>
                  setConfigs((prev) =>
                    prev.map((c) =>
                      c.method === cfg.method ? { ...c, instructionsEn: e.target.value } : c
                    )
                  )
                }
                className="w-full rounded-xl border border-stone-300 px-3 py-1.5 text-xs"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {cfg.method !== 'CASH' ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-700">
                    <ImagePlus className="h-3.5 w-3.5" />
                    Upload QR
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleUploadMethodQr(cfg.method, file);
                      }}
                    />
                  </label>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  onClick={() => handleSaveConfig(cfg)}
                  className="rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-semibold text-amber-100"
                >
                  {t.saveChanges}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {inspectPayment && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <div className="flex items-center gap-2">
                <FileText className="h-5 w-5 text-amber-700" />
                <h3 className="font-display text-xl font-bold text-stone-900">
                  {inspectPayment.paymentNumber}
                </h3>
              </div>
              <button type="button" onClick={() => setInspectPayment(null)}>
                <X className="h-5 w-5 text-stone-500" />
              </button>
            </div>

            {inspectPayment.evidenceImageUrl && (
              <div>
                <p className="mb-1.5 text-xs font-bold text-stone-700">Submitted Evidence</p>
                <img
                  src={inspectPayment.evidenceImageUrl}
                  alt="Payment evidence"
                  className="max-h-64 w-full rounded-2xl border border-stone-200 object-contain"
                />
              </div>
            )}

            <div className="space-y-2">
              <p className="text-xs font-bold text-stone-700">Immutable Verification History</p>
              {verifLogs.map((v) => (
                <div key={v.id} className="rounded-xl border border-stone-100 bg-stone-50 p-2.5 text-xs">
                  <div className="flex justify-between font-semibold">
                    <span>{v.action}</span>
                    <span className="text-[11px] text-stone-500">
                      {new Date(v.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-stone-600">{v.note}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {activeReceipt && (
        <ReceiptModal receipt={activeReceipt} onClose={() => setActiveReceipt(null)} />
      )}
    </div>
  );
}
