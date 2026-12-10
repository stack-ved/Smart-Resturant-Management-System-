import { useCallback, useEffect, useState } from 'react';
import { io as createSocket } from 'socket.io-client';
import type { OrderChangeRequestRecord, OrderChangeRequestStatus } from '@rms/shared';
import { AlertCircle, CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';

export function OrderRequestsPanel() {
  const { t } = useI18n();
  const [requests, setRequests] = useState<OrderChangeRequestRecord[]>([]);
  const [filter, setFilter] = useState<'ALL' | OrderChangeRequestStatus>('PENDING');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = filter === 'ALL' ? '' : `?status=${filter}`;
      const res = await apiRequest<{ requests: OrderChangeRequestRecord[] }>(
        `/api/staff/order-requests${qs}`
      );
      setRequests(res.requests ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load order requests');
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  useEffect(() => {
    const socket = createSocket({ withCredentials: true });
    socket.on('order-request:updated', () => {
      loadRequests();
    });
    return () => {
      socket.disconnect();
    };
  }, [loadRequests]);

  async function handleApprove(req: OrderChangeRequestRecord) {
    setError(null);
    setDecidingId(req.id);
    try {
      await apiRequest(`/api/staff/order-requests/${req.id}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'APPROVE',
          decisionNote: 'Approved by staff',
          expectedVersion: req.version,
        }),
      });
      await loadRequests();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to approve request');
    } finally {
      setDecidingId(null);
    }
  }

  async function handleReject(req: OrderChangeRequestRecord) {
    setError(null);
    if (rejectNote.trim().length < 3) {
      setError('A clear rejection reason (min 3 characters) is required');
      return;
    }
    setDecidingId(req.id);
    try {
      await apiRequest(`/api/staff/order-requests/${req.id}/decide`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'REJECT',
          decisionNote: rejectNote.trim(),
          expectedVersion: req.version,
        }),
      });
      setRejectingId(null);
      setRejectNote('');
      await loadRequests();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reject request');
    } finally {
      setDecidingId(null);
    }
  }

  return (
    <div className="space-y-4" data-testid="staff-order-requests-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold text-stone-900">
            {t.orderRequestsSection.title}
          </h2>
          <p className="text-xs text-stone-500">
            Review customer cancellation and modification requests with financial & bill safeguards.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-xl border border-stone-200 bg-white p-1">
            {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                  filter === f ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={loadRequests}
            className="rounded-xl border border-stone-200 bg-white p-2 text-stone-600 hover:bg-stone-50"
            aria-label="Refresh requests"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="h-40 animate-pulse rounded-2xl bg-white" />
      ) : requests.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-xs text-stone-500">
          No {filter.toLowerCase()} order change requests found.
        </div>
      ) : (
        <div className="space-y-3">
          {requests.map((req) => (
            <div
              key={req.id}
              data-testid={`staff-request-card-${req.orderNumber}`}
              className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 border-b border-stone-100 pb-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-800">
                      {req.requestNumber}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        req.requestType === 'CANCEL'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-sky-100 text-sky-800'
                      }`}
                    >
                      {req.requestType}
                    </span>
                    <span className="text-xs font-semibold text-stone-700">
                      {req.orderNumber} · Table {req.tableNumber} ({req.customerName})
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-stone-600">
                    Order Status: <strong>{req.orderStatus}</strong>
                    {req.billStatus ? ` · Linked Bill Status: ${req.billStatus}` : ' · Unbilled'}
                  </p>
                </div>

                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold ${
                    req.status === 'PENDING'
                      ? 'bg-amber-100 text-amber-900'
                      : req.status === 'APPROVED'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-rose-100 text-rose-800'
                  }`}
                >
                  {req.status === 'PENDING' && <Clock className="h-3.5 w-3.5" />}
                  {req.status === 'APPROVED' && <CheckCircle2 className="h-3.5 w-3.5" />}
                  {req.status === 'REJECTED' && <XCircle className="h-3.5 w-3.5" />}
                  {req.status}
                </span>
              </div>

              <p className="rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-800">
                <strong>Customer Reason:</strong> {req.reason}
              </p>

              <div className="grid gap-3 sm:grid-cols-2 text-xs">
                <div className="rounded-xl border border-stone-200 p-3">
                  <p className="font-bold text-stone-700">
                    Current Order (Rs. {req.previousSnapshot.totalAmount.toFixed(2)})
                  </p>
                  <ul className="mt-1.5 space-y-1 text-[11px] text-stone-600">
                    {req.previousSnapshot.items.map((it) => (
                      <li key={it.id}>
                        {it.quantity}× {it.itemNameEn} — Rs. {it.lineTotal.toFixed(2)}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/30 p-3">
                  <p className="font-bold text-stone-800">
                    Proposed After Approval (Rs. {req.proposedSnapshot.totalAmount.toFixed(2)})
                  </p>
                  {req.requestType === 'CANCEL' ? (
                    <p className="mt-1.5 text-[11px] text-rose-700">
                      Order will transition to CANCELLED. Unpaid unused bills are voided; paid orders
                      generate a Refund Pending financial adjustment record.
                    </p>
                  ) : (
                    <ul className="mt-1.5 space-y-1 text-[11px] text-stone-700">
                      {req.proposedSnapshot.items.map((it) => (
                        <li key={it.id}>
                          {it.quantity}× {it.itemNameEn} — Rs. {it.lineTotal.toFixed(2)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {req.financialAdjustment && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                  <strong>Financial Adjustment ({req.financialAdjustment.adjustmentNumber}):</strong>{' '}
                  {req.financialAdjustment.adjustmentType} — Rs.{' '}
                  {req.financialAdjustment.amount.toFixed(2)} ({req.financialAdjustment.status})
                </div>
              )}

              {req.status !== 'PENDING' && req.reviewNote && (
                <p className="text-xs text-stone-600">
                  Reviewed by <strong>{req.reviewedByStaffName ?? 'Staff'}</strong> (
                  {req.reviewedByRole}): {req.reviewNote}
                </p>
              )}

              {req.status === 'PENDING' && (
                <div className="space-y-2 pt-1">
                  {rejectingId === req.id ? (
                    <div className="space-y-2 rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                      <textarea
                        value={rejectNote}
                        onChange={(e) => setRejectNote(e.target.value)}
                        placeholder={t.orderRequestsSection.rejectionNotePlaceholder}
                        rows={2}
                        data-testid={`reject-note-input-${req.orderNumber}`}
                        className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setRejectingId(null);
                            setRejectNote('');
                          }}
                          className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold"
                        >
                          {t.cancel}
                        </button>
                        <button
                          type="button"
                          disabled={decidingId === req.id}
                          onClick={() => handleReject(req)}
                          data-testid={`confirm-reject-request-${req.orderNumber}`}
                          className="rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          Confirm Reject
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRejectingId(req.id);
                          setRejectNote('');
                        }}
                        data-testid={`reject-request-btn-${req.orderNumber}`}
                        className="rounded-xl border border-rose-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        {t.orderRequestsSection.reject}
                      </button>
                      <button
                        type="button"
                        disabled={decidingId === req.id}
                        onClick={() => handleApprove(req)}
                        data-testid={`approve-request-btn-${req.orderNumber}`}
                        className="rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-semibold text-amber-100 hover:bg-stone-800 disabled:opacity-50"
                      >
                        {t.orderRequestsSection.approve}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
