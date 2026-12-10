import React, { useRef, useState } from 'react';
import type {
  BillSummary,
  PaymentMethod,
  PaymentMethodConfig,
  PaymentRecord,
} from '@rms/shared';
import { Banknote, CheckCircle2, Clock, ImagePlus, Receipt, Smartphone, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { useOptionalNetwork } from '../../context/NetworkContext';
import { apiRequest, ApiError } from '../../lib/api';

interface Props {
  bill: BillSummary;
  methods: PaymentMethodConfig[];
  sessionToken: string;
  onClose: () => void;
  onUpdated: (bill: BillSummary) => void;
  onOpenReceipt: (billId: string) => void;
}

export function CustomerPaymentModal({
  bill,
  methods,
  sessionToken,
  onClose,
  onUpdated,
  onOpenReceipt,
}: Props) {
  const { language, t } = useI18n();
  const network = useOptionalNetwork();
  const isOnline = network?.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
  const enabledMethods = methods.filter((m) => m.isEnabled);
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(
    enabledMethods[0]?.method ?? 'CASH'
  );
  const [txRef, setTxRef] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mutationIdRef = useRef<string | null>(null);
  const activeConfig = enabledMethods.find((m) => m.method === selectedMethod) ?? null;
  const latestPayment: PaymentRecord | null = bill.payments[0] ?? null;

  async function handleUploadEvidence(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('evidence', file);
      const res = await apiRequest<{ evidenceImageUrl: string }>(
        '/api/public/payments/upload-evidence',
        {
          method: 'POST',
          headers: { 'X-Customer-Session': sessionToken },
          body: fd,
        }
      );
      setEvidenceUrl(res.evidenceImageUrl);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to upload payment evidence');
    } finally {
      setUploading(false);
    }
  }

  async function handleSubmitPayment(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }

    if (selectedMethod !== 'CASH' && txRef.trim().length < 3) {
      setError('Please enter your transaction reference code');
      return;
    }

    if (!mutationIdRef.current) {
      mutationIdRef.current = crypto.randomUUID();
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ bill: BillSummary }>('/api/public/payments', {
        method: 'POST',
        headers: { 'X-Customer-Session': sessionToken },
        body: JSON.stringify({
          billId: bill.id,
          method: selectedMethod,
          transactionReference: txRef.trim(),
          evidenceImageUrl: evidenceUrl,
          clientMutationId: mutationIdRef.current,
        }),
      });
      mutationIdRef.current = null;
      onUpdated(res.bill);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit payment');
    } finally {
      setSubmitting(false);
    }
  }

  const awaitingPending = bill.payments.some(
    (p) => p.status === 'SUBMITTED_FOR_VERIFICATION' || p.status === 'PENDING'
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-stone-950/50 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      data-testid="customer-payment-modal"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-6 space-y-4">
        <div className="flex items-start justify-between gap-2 border-b border-stone-100 pb-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
              {t.billing.billNumber} {bill.billNumber} · Table {bill.tableNumber}
            </p>
            <h2 className="font-display text-2xl font-bold text-stone-900">
              {t.billing.paymentTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close payment popup"
            className="rounded-full p-1 text-stone-500 hover:bg-stone-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Itemized Bill Summary */}
        <div className="rounded-2xl border border-stone-200 bg-stone-50/70 p-4 text-xs space-y-1.5">
          <div className="flex justify-between text-stone-600">
            <span>{t.customer.subtotal}</span>
            <span>Rs. {bill.subtotal.toFixed(2)}</span>
          </div>
          {bill.discountAmount > 0 && (
            <div className="flex justify-between text-emerald-700 font-semibold">
              <span>{t.billing.discount}</span>
              <span>-Rs. {bill.discountAmount.toFixed(2)}</span>
            </div>
          )}
          {bill.serviceChargeAmount > 0 && (
            <div className="flex justify-between text-stone-600">
              <span>
                {t.customer.serviceCharge} ({bill.serviceChargePercent}%)
              </span>
              <span>Rs. {bill.serviceChargeAmount.toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between text-stone-600">
            <span>
              {t.customer.vat} ({bill.vatPercent}%)
            </span>
            <span>Rs. {bill.vatAmount.toFixed(2)}</span>
          </div>
          <div className="flex justify-between border-t border-stone-200 pt-2 text-sm font-bold text-stone-900">
            <span>{t.billing.amountDue}</span>
            <span data-testid="payment-amount-due">Rs. {bill.remainingAmount.toFixed(2)}</span>
          </div>
        </div>

        {bill.status === 'PAID' ? (
          <div className="rounded-2xl border border-emerald-300 bg-emerald-50 p-4 text-center space-y-3">
            <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-700" />
            <p className="text-sm font-bold text-emerald-900">{t.billing.paidSuccess}</p>
            <button
              type="button"
              onClick={() => onOpenReceipt(bill.id)}
              data-testid="payment-view-receipt-btn"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
            >
              <Receipt className="h-4 w-4" />
              {t.billing.viewReceipt}
            </button>
          </div>
        ) : awaitingPending && latestPayment ? (
          <div
            className="rounded-2xl border border-amber-300 bg-amber-50 p-4 space-y-2 text-xs"
            data-testid="payment-pending-banner"
          >
            <div className="flex items-center gap-2 font-bold text-amber-950">
              <Clock className="h-4 w-4 text-amber-700" />
              {latestPayment.method === 'CASH'
                ? t.billing.awaitingCash
                : t.billing.awaitingVerification}
            </div>
            <p className="text-stone-700">
              {latestPayment.paymentNumber} · {latestPayment.method} · Rs.{' '}
              {latestPayment.amount.toFixed(2)}
            </p>
            {latestPayment.transactionReference && (
              <p className="text-stone-600">Ref: {latestPayment.transactionReference}</p>
            )}
          </div>
        ) : (
          <>
            {latestPayment?.status === 'REJECTED' && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                <strong>{t.billing.rejectedPayment}:</strong> {latestPayment.verificationNote}
              </div>
            )}

            <form onSubmit={handleSubmitPayment} className="space-y-4">
              <div>
                <p className="mb-2 text-xs font-bold uppercase tracking-wider text-stone-700">
                  {t.billing.selectMethod}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {enabledMethods.map((m) => {
                    const label = language === 'ne' ? m.displayNameNe : m.displayNameEn;
                    const active = m.method === selectedMethod;
                    return (
                      <button
                        key={m.method}
                        type="button"
                        onClick={() => setSelectedMethod(m.method)}
                        data-testid={`select-payment-${m.method}`}
                        className={`flex items-center gap-2 rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                          active
                            ? 'border-amber-600 bg-amber-50 text-amber-950'
                            : 'border-stone-200 bg-white text-stone-700'
                        }`}
                      >
                        {m.method === 'CASH' ? (
                          <Banknote className="h-4 w-4 text-emerald-700" />
                        ) : (
                          <Smartphone className="h-4 w-4 text-amber-700" />
                        )}
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeConfig && (
                <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 text-xs space-y-2">
                  {activeConfig.qrImageUrl && (
                    <img
                      src={activeConfig.qrImageUrl}
                      alt={activeConfig.displayNameEn}
                      className="mx-auto h-36 w-36 rounded-xl border border-stone-200 bg-white object-contain p-1"
                    />
                  )}
                  {activeConfig.accountName && (
                    <p>
                      <strong>Account Name:</strong> {activeConfig.accountName}
                    </p>
                  )}
                  {activeConfig.accountNumber && (
                    <p>
                      <strong>Account / ID:</strong> {activeConfig.accountNumber}
                    </p>
                  )}
                  {activeConfig.bankName && (
                    <p>
                      <strong>Bank:</strong> {activeConfig.bankName}
                    </p>
                  )}
                  <p className="text-stone-600">
                    {language === 'ne' && activeConfig.instructionsNe
                      ? activeConfig.instructionsNe
                      : activeConfig.instructionsEn}
                  </p>
                </div>
              )}

              {selectedMethod !== 'CASH' && (
                <div className="space-y-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-stone-700">
                      {t.billing.txRefLabel}
                    </label>
                    <input
                      type="text"
                      required
                      value={txRef}
                      onChange={(e) => setTxRef(e.target.value)}
                      placeholder={t.billing.txRefPlaceholder}
                      data-testid="payment-tx-ref-input"
                      className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-amber-600 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-700">
                      <ImagePlus className="h-4 w-4" />
                      {uploading ? 'Uploading...' : t.billing.uploadProof}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={handleUploadEvidence}
                        className="hidden"
                      />
                    </label>
                    {evidenceUrl && (
                      <span className="text-[11px] font-semibold text-emerald-700">
                        Screenshot attached
                      </span>
                    )}
                  </div>
                </div>
              )}

              {(!isOnline || !navigator.onLine) && (
                <div
                  data-testid="payment-offline-blocked"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-semibold text-amber-950"
                >
                  {t.offlineSync.financialBlockedOffline}
                </div>
              )}

              {error && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || uploading || !isOnline}
                data-testid="submit-payment-btn"
                className="w-full rounded-xl bg-[#1C1917] py-3 text-sm font-semibold text-amber-100 hover:bg-stone-800 disabled:opacity-50"
              >
                {submitting
                  ? '...'
                  : selectedMethod === 'CASH'
                    ? t.billing.requestCash
                    : t.billing.submitPayment}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
