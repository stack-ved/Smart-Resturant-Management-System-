import type {
  BillSummary,
  CustomerOrder,
  OrderChangeRequestRecord,
  OrderStatus,
  SyncConflictDetail,
} from '@rms/shared';
import {
  AlertTriangle,
  CheckCircle2,
  ChefHat,
  Clock,
  CreditCard,
  Edit3,
  PackageCheck,
  Receipt,
  Sparkles,
  Star,
  XCircle,
} from 'lucide-react';
import { useI18n } from '../../context/I18nContext';

const PROGRESS_STEPS: Array<{
  status: OrderStatus;
  labelKey: keyof ReturnType<typeof import('@rms/shared').getDictionary>['orderStatus'];
}> = [
  { status: 'NEW', labelKey: 'NEW' },
  { status: 'ACCEPTED', labelKey: 'ACCEPTED' },
  { status: 'PREPARING', labelKey: 'PREPARING' },
  { status: 'READY', labelKey: 'READY' },
  { status: 'SERVED', labelKey: 'SERVED' },
];

function getStepIndex(status: OrderStatus): number {
  if (status === 'COMPLETED') return 4;
  return PROGRESS_STEPS.findIndex((s) => s.status === status);
}

export interface QueuedOfflineOrderView {
  clientMutationId: string;
  customerName: string;
  status: 'QUEUED' | 'SYNCING' | 'CONFLICT' | 'FAILED';
  createdAt: string;
  itemsSummary: Array<{ nameEn: string; nameNe: string; quantity: number; lineTotal: number }>;
  estimatedTotal: number;
  lastError: string | null;
  conflictDetail: SyncConflictDetail | null;
}

interface Props {
  orders: CustomerOrder[];
  queuedOrders?: QueuedOfflineOrderView[];
  bills?: BillSummary[];
  orderRequests?: OrderChangeRequestRecord[];
  submittedFeedbackOrderIds?: Set<string>;
  onPayOrder?: (orderId: string) => void;
  onViewReceipt?: (billId: string) => void;
  onLeaveFeedback?: (order: CustomerOrder) => void;
  onRequestChange?: (order: CustomerOrder) => void;
  onReviewOfflineConflict?: (clientMutationId: string) => void;
  onDiscardOfflineOrder?: (clientMutationId: string) => void;
}

export function OrderTrackingPanel({
  orders,
  queuedOrders = [],
  bills = [],
  orderRequests = [],
  submittedFeedbackOrderIds,
  onPayOrder,
  onViewReceipt,
  onLeaveFeedback,
  onRequestChange,
  onReviewOfflineConflict,
  onDiscardOfflineOrder,
}: Props) {
  const { language, t } = useI18n();

  if (orders.length === 0 && queuedOrders.length === 0) {
    return (
      <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
        {t.customer.noOrdersYet}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {queuedOrders.map((qo) => {
        const isConflict = qo.status === 'CONFLICT' || qo.status === 'FAILED';
        return (
          <div
            key={qo.clientMutationId}
            data-testid={`pending-sync-order-${qo.clientMutationId}`}
            className={`rounded-3xl border p-5 shadow-xs space-y-3 ${
              isConflict
                ? 'border-rose-300 bg-rose-50/70'
                : 'border-amber-300 bg-amber-50/60'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200/70 pb-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-amber-900">
                  {t.offlineSync.queuedBadge}
                </p>
                <p className="text-xs text-stone-600">
                  {qo.customerName} · {new Date(qo.createdAt).toLocaleTimeString()}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                  isConflict ? 'bg-rose-100 text-rose-800' : 'bg-amber-100 text-amber-900'
                }`}
              >
                {isConflict ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <Clock className="h-3.5 w-3.5" />
                )}
                {isConflict ? qo.status : t.offlineSync.queuedBadge}
              </span>
            </div>

            <div
              className={`rounded-xl px-3 py-2 text-xs font-medium ${
                isConflict
                  ? 'border border-rose-200 bg-white text-rose-800'
                  : 'border border-amber-200 bg-white text-amber-950'
              }`}
            >
              {isConflict
                ? qo.conflictDetail?.message || qo.lastError || 'Sync conflict detected.'
                : t.offlineSync.notConfirmedNotice}
            </div>

            <div className="space-y-1.5 text-xs">
              {qo.itemsSummary.map((it, idx) => (
                <div key={idx} className="flex justify-between">
                  <span className="font-semibold text-stone-800">
                    {it.quantity}× {language === 'ne' && it.nameNe ? it.nameNe : it.nameEn}
                  </span>
                  <span className="font-semibold text-stone-800">
                    Rs. {it.lineTotal.toFixed(2)}
                  </span>
                </div>
              ))}
            </div>

            {isConflict && (
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                {onDiscardOfflineOrder && (
                  <button
                    type="button"
                    onClick={() => onDiscardOfflineOrder(qo.clientMutationId)}
                    className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700"
                  >
                    {t.offlineSync.discardAction}
                  </button>
                )}
                {onReviewOfflineConflict && (
                  <button
                    type="button"
                    onClick={() => onReviewOfflineConflict(qo.clientMutationId)}
                    className="rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-semibold text-amber-100"
                  >
                    {t.offlineSync.reviewResubmit}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {orders.map((order) => {
        const isTerminalNeg = order.status === 'REJECTED' || order.status === 'CANCELLED';
        const stepIdx = getStepIndex(order.status);
        const linkedBill = bills.find((b) => b.orderIds.includes(order.id)) ?? null;
        const isReadyOrServed =
          order.status === 'READY' || order.status === 'SERVED' || order.status === 'COMPLETED';
        const isActiveForRequest =
          order.status === 'NEW' ||
          order.status === 'ACCEPTED' ||
          order.status === 'PREPARING' ||
          order.status === 'READY' ||
          order.status === 'SERVED';
        const orderReqList = orderRequests.filter((r) => r.orderId === order.id);
        const latestReq = orderReqList[0] ?? null;
        const hasPendingReq = orderReqList.some((r) => r.status === 'PENDING');

        return (
          <div
            key={order.id}
            className="rounded-3xl border border-stone-200 bg-white p-5 shadow-xs space-y-4"
            data-testid={`tracked-order-${order.orderNumber}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                  {order.orderNumber}
                </p>
                <p className="text-xs text-stone-500">
                  {order.customerName} · {new Date(order.createdAt).toLocaleTimeString()}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${
                  isTerminalNeg
                    ? 'bg-rose-50 text-rose-700'
                    : order.status === 'READY'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-amber-50 text-amber-900'
                }`}
              >
                {order.status === 'NEW' && <Clock className="h-3.5 w-3.5" />}
                {order.status === 'ACCEPTED' && <CheckCircle2 className="h-3.5 w-3.5" />}
                {order.status === 'PREPARING' && <ChefHat className="h-3.5 w-3.5" />}
                {order.status === 'READY' && <Sparkles className="h-3.5 w-3.5" />}
                {(order.status === 'SERVED' || order.status === 'COMPLETED') && (
                  <PackageCheck className="h-3.5 w-3.5" />
                )}
                {isTerminalNeg && <XCircle className="h-3.5 w-3.5" />}
                {t.orderStatus[order.status]}
              </span>
            </div>

            {!isTerminalNeg ? (
              <div>
                <div className="grid grid-cols-5 gap-1.5">
                  {PROGRESS_STEPS.map((step, i) => {
                    const reached = i <= stepIdx;
                    return (
                      <div key={step.status} className="space-y-1.5 text-center">
                        <div
                          className={`h-1.5 rounded-full transition-all ${
                            reached ? 'bg-amber-600' : 'bg-stone-200'
                          }`}
                        />
                        <p
                          className={`text-[10px] font-semibold ${
                            reached ? 'text-stone-900' : 'text-stone-400'
                          }`}
                        >
                          {step.status === 'SERVED' && order.status === 'COMPLETED'
                            ? t.orderStatus.COMPLETED
                            : t.orderStatus[step.labelKey]}
                        </p>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-3 rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-600">
                  {t.customer.statusHint[order.status]}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {t.customer.statusHint[order.status]}
                {order.rejectionReason ? ` Reason: ${order.rejectionReason}` : ''}
              </div>
            )}

            <div className="space-y-2 border-t border-stone-100 pt-3">
              {order.items.map((it) => (
                <div key={it.id} className="flex justify-between text-xs">
                  <div>
                    <span className="font-semibold text-stone-800">
                      {it.quantity}×{' '}
                      {language === 'ne' && it.itemNameNe ? it.itemNameNe : it.itemNameEn}
                    </span>
                    {it.sizeName && <span className="text-stone-500"> ({it.sizeName})</span>}
                    {it.addons.length > 0 && (
                      <p className="text-[11px] text-stone-500">
                        + {it.addons.map((a) => a.nameEn).join(', ')}
                      </p>
                    )}
                  </div>
                  <span className="font-semibold text-stone-800">Rs. {it.lineTotal.toFixed(2)}</span>
                </div>
              ))}
              <div className="flex justify-between border-t border-stone-100 pt-2 text-xs font-bold text-stone-900">
                <span>{t.customer.payableTotal}</span>
                <span>
                  Rs. {(linkedBill ? linkedBill.totalAmount : order.totalAmount).toFixed(2)}
                </span>
              </div>
            </div>

            {latestReq && (
              <div
                data-testid={`order-request-status-${order.orderNumber}`}
                className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
                  latestReq.status === 'PENDING'
                    ? 'border-amber-200 bg-amber-50/70 text-amber-900'
                    : latestReq.status === 'APPROVED'
                      ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
                      : 'border-rose-200 bg-rose-50/70 text-rose-800'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-bold">
                  <span>
                    {latestReq.requestNumber} ({latestReq.requestType}) —{' '}
                    {latestReq.status === 'PENDING'
                      ? t.orderRequestsSection.pendingBadge
                      : latestReq.status === 'APPROVED'
                        ? t.orderRequestsSection.approvedBadge
                        : t.orderRequestsSection.rejectedBadge}
                  </span>
                  {latestReq.financialAdjustment && (
                    <span className="rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-bold">
                      {latestReq.financialAdjustment.adjustmentType === 'REFUND_PENDING'
                        ? `${t.orderRequestsSection.refundPending}: Rs. ${latestReq.financialAdjustment.amount.toFixed(2)}`
                        : latestReq.financialAdjustment.adjustmentType === 'ADDITIONAL_PAYMENT_DUE'
                          ? `${t.orderRequestsSection.additionalDue}: Rs. ${latestReq.financialAdjustment.amount.toFixed(2)}`
                          : latestReq.financialAdjustment.adjustmentType}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] opacity-90">Reason: {latestReq.reason}</p>
                {latestReq.reviewNote && (
                  <p className="mt-0.5 text-[11px] font-semibold">
                    Staff note: {latestReq.reviewNote}
                  </p>
                )}
              </div>
            )}

            {isActiveForRequest && onRequestChange && !hasPendingReq && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => onRequestChange(order)}
                  data-testid={`request-change-btn-${order.orderNumber}`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-700 hover:border-amber-400 hover:bg-amber-50/60"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  {t.orderRequestsSection.requestChange}
                </button>
              </div>
            )}

            {isReadyOrServed &&
              !isTerminalNeg &&
              (onPayOrder ||
                (linkedBill && onViewReceipt) ||
                ((order.status === 'SERVED' || order.status === 'COMPLETED') && onLeaveFeedback)) && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {linkedBill?.status === 'PAID' || order.isPaid ? (
                    <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-bold text-emerald-700">
                      {t.billing.paidSuccess}
                    </span>
                  ) : linkedBill?.payments.some((p) => p.status === 'SUBMITTED_FOR_VERIFICATION') ? (
                    <span className="rounded-full bg-amber-50 px-2.5 py-1 font-bold text-amber-800">
                      {t.billing.awaitingVerification}
                    </span>
                  ) : linkedBill?.payments.some((p) => p.status === 'PENDING') ? (
                    <span className="rounded-full bg-amber-50 px-2.5 py-1 font-bold text-amber-800">
                      {t.billing.awaitingCash}
                    </span>
                  ) : null}
                  {submittedFeedbackOrderIds?.has(order.id) && (
                    <span className="rounded-full bg-amber-50 px-2.5 py-1 font-bold text-amber-800">
                      {t.feedback.feedbackSubmitted}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {!(linkedBill?.status === 'PAID' || order.isPaid) && onPayOrder && (
                    <button
                      type="button"
                      onClick={() => onPayOrder(order.id)}
                      data-testid={`pay-order-btn-${order.orderNumber}`}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-2 text-xs font-semibold text-amber-100 hover:bg-stone-800"
                    >
                      <CreditCard className="h-3.5 w-3.5" />
                      Pay Now
                    </button>
                  )}
                  {linkedBill && onViewReceipt && (
                    <button
                      type="button"
                      onClick={() => onViewReceipt(linkedBill.id)}
                      data-testid={`receipt-btn-${order.orderNumber}`}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                    >
                      <Receipt className="h-3.5 w-3.5" />
                      {t.billing.viewReceipt}
                    </button>
                  )}
                  {(order.status === 'SERVED' || order.status === 'COMPLETED') &&
                    onLeaveFeedback &&
                    !submittedFeedbackOrderIds?.has(order.id) && (
                      <button
                        type="button"
                        onClick={() => onLeaveFeedback(order)}
                        data-testid={`feedback-btn-${order.orderNumber}`}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-600" />
                        {t.feedback.rateYourMeal}
                      </button>
                    )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
