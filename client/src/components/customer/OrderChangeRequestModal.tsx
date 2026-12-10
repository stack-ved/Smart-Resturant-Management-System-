import { useRef, useState } from 'react';
import {
  roundMoney,
  type CustomerOrder,
  type MenuItem,
  type OrderChangeRequestRecord,
  type OrderChangeRequestType,
} from '@rms/shared';
import { AlertCircle, Minus, Plus, Trash2, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { isNetworkConnectivityError } from '../../lib/syncEngine';
import { useI18n } from '../../context/I18nContext';
import { useOptionalNetwork } from '../../context/NetworkContext';

interface EditableLine {
  menuItemId: string;
  nameEn: string;
  nameNe: string;
  unitPriceWithAddons: number;
  quantity: number;
  specialInstructions: string;
  addonIds: string[];
  sizeId: string | null;
  spiceLevel: CustomerOrder['items'][number]['spiceLevel'];
}

interface Props {
  order: CustomerOrder;
  menuItems: MenuItem[];
  customerSessionToken: string;
  qrToken?: string;
  customerSessionId?: string;
  onClose: () => void;
  onSubmitted: (request: OrderChangeRequestRecord) => void;
  onQueuedOffline?: (clientMutationId: string) => void;
}

export function OrderChangeRequestModal({
  order,
  menuItems,
  customerSessionToken,
  qrToken,
  customerSessionId,
  onClose,
  onSubmitted,
  onQueuedOffline,
}: Props) {
  const { language, t } = useI18n();
  const network = useOptionalNetwork();
  const isOnline = network?.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [requestType, setRequestType] = useState<OrderChangeRequestType>('CANCEL');
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<EditableLine[]>(() =>
    order.items.map((it) => ({
      menuItemId: it.menuItemId,
      nameEn: it.itemNameEn,
      nameNe: it.itemNameNe,
      unitPriceWithAddons: roundMoney(it.unitPrice + it.addonsTotal),
      quantity: it.quantity,
      specialInstructions: it.specialInstructions,
      addonIds: it.addons.map((a) => a.id),
      sizeId: null,
      spiceLevel: it.spiceLevel,
    }))
  );
  const [addItemId, setAddItemId] = useState<string>(() => {
    const first = menuItems.find((m) => m.isAvailable && m.isActive);
    return first?.id ?? '';
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mutationIdRef = useRef<string | null>(null);

  function updateQty(index: number, delta: number) {
    mutationIdRef.current = null;
    setLines((prev) =>
      prev
        .map((line, i) => (i === index ? { ...line, quantity: line.quantity + delta } : line))
        .filter((line) => line.quantity > 0)
    );
  }

  function handleAddMenuItem() {
    const found = menuItems.find((m) => m.id === addItemId && m.isAvailable && m.isActive);
    if (!found) return;
    mutationIdRef.current = null;
    const defaultSize = found.sizes.find((s) => s.isDefault) ?? found.sizes[0] ?? null;
    const price = roundMoney(found.basePrice + (defaultSize?.priceDelta ?? 0));
    setLines((prev) => [
      ...prev,
      {
        menuItemId: found.id,
        nameEn: found.nameEn,
        nameNe: found.nameNe,
        unitPriceWithAddons: price,
        quantity: 1,
        specialInstructions: '',
        addonIds: [],
        sizeId: defaultSize?.id ?? null,
        spiceLevel: null,
      },
    ]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (reason.trim().length < 3) {
      setError('Please enter a reason (at least 3 characters).');
      return;
    }
    if (requestType === 'MODIFY' && lines.length === 0) {
      setError('Select at least one dish for a modification request.');
      return;
    }

    if (!mutationIdRef.current) {
      mutationIdRef.current = crypto.randomUUID();
    }

    const requestPayload = {
      requestType,
      reason: reason.trim(),
      clientMutationId: mutationIdRef.current,
      items:
        requestType === 'MODIFY'
          ? lines.map((l) => ({
              menuItemId: l.menuItemId,
              sizeId: l.sizeId,
              spiceLevel: l.spiceLevel,
              addonIds: l.addonIds,
              quantity: l.quantity,
              specialInstructions: l.specialInstructions,
            }))
          : undefined,
    };

    if ((!isOnline || !navigator.onLine) && network) {
      await network.enqueueMutation({
        clientMutationId: mutationIdRef.current,
        entityType: 'order',
        entityId: order.id,
        operation: 'ORDER_CHANGE_REQUEST_CREATE',
        payload: requestPayload,
        actorType: 'CUSTOMER',
        customerSessionId: customerSessionId ?? order.customerSessionId ?? null,
        qrToken: qrToken ?? null,
      });
      onQueuedOffline?.(mutationIdRef.current);
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ request: OrderChangeRequestRecord }>(
        `/api/public/orders/${order.id}/requests`,
        {
          method: 'POST',
          headers: { 'X-Customer-Session': customerSessionToken },
          body: JSON.stringify(requestPayload),
        }
      );
      onSubmitted(res.request);
    } catch (err) {
      if (isNetworkConnectivityError(err) && network) {
        network.reportOfflineError();
        await network.enqueueMutation({
          clientMutationId: mutationIdRef.current!,
          entityType: 'order',
          entityId: order.id,
          operation: 'ORDER_CHANGE_REQUEST_CREATE',
          payload: requestPayload,
          actorType: 'CUSTOMER',
          customerSessionId: customerSessionId ?? order.customerSessionId ?? null,
          qrToken: qrToken ?? null,
        });
        onQueuedOffline?.(mutationIdRef.current!);
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to submit request');
    } finally {
      setSubmitting(false);
    }
  }

  const availableMenuItems = menuItems.filter((m) => m.isAvailable && m.isActive);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4"
      data-testid="order-change-request-modal"
    >
      <div className="w-full max-w-lg rounded-3xl border border-stone-200 bg-white p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
              {order.orderNumber}
            </p>
            <h2 className="font-display text-xl font-bold text-stone-900">
              {t.orderRequestsSection.requestChange}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-stone-100 p-1">
            <button
              type="button"
              onClick={() => setRequestType('CANCEL')}
              data-testid="request-type-cancel"
              className={`rounded-xl py-2 text-xs font-bold transition ${
                requestType === 'CANCEL'
                  ? 'bg-rose-600 text-white shadow-xs'
                  : 'text-stone-700 hover:bg-white/60'
              }`}
            >
              {t.orderRequestsSection.requestCancel}
            </button>
            <button
              type="button"
              onClick={() => setRequestType('MODIFY')}
              data-testid="request-type-modify"
              className={`rounded-xl py-2 text-xs font-bold transition ${
                requestType === 'MODIFY'
                  ? 'bg-[#1C1917] text-amber-100 shadow-xs'
                  : 'text-stone-700 hover:bg-white/60'
              }`}
            >
              {t.orderRequestsSection.requestModify}
            </button>
          </div>

          {requestType === 'MODIFY' && (
            <div className="space-y-3 rounded-2xl border border-stone-200 bg-stone-50/70 p-3.5">
              <p className="text-xs font-bold text-stone-800">Requested Items</p>
              <div className="space-y-2">
                {lines.map((line, idx) => (
                  <div
                    key={`${line.menuItemId}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-stone-900">
                        {language === 'ne' && line.nameNe ? line.nameNe : line.nameEn}
                      </p>
                      <p className="text-[11px] text-stone-500">
                        Rs. {line.unitPriceWithAddons.toFixed(2)} each
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateQty(idx, -1)}
                        className="rounded-lg border border-stone-200 p-1 hover:bg-stone-100"
                        aria-label="Decrease quantity"
                      >
                        {line.quantity === 1 ? (
                          <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                        ) : (
                          <Minus className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <span className="w-6 text-center font-bold">{line.quantity}</span>
                      <button
                        type="button"
                        onClick={() => updateQty(idx, 1)}
                        className="rounded-lg border border-stone-200 p-1 hover:bg-stone-100"
                        aria-label="Increase quantity"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {availableMenuItems.length > 0 && (
                <div className="flex gap-2 pt-1">
                  <select
                    value={addItemId}
                    onChange={(e) => setAddItemId(e.target.value)}
                    className="flex-1 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs"
                  >
                    {availableMenuItems.map((m) => (
                      <option key={m.id} value={m.id}>
                        {language === 'ne' && m.nameNe ? m.nameNe : m.nameEn} (Rs.{' '}
                        {m.basePrice.toFixed(0)})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleAddMenuItem}
                    className="rounded-xl border border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    + Add Dish
                  </button>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-stone-700">
              {t.orderRequestsSection.reasonLabel}
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t.orderRequestsSection.reasonPlaceholder}
              rows={3}
              required
              data-testid="order-request-reason-input"
              className="mt-1.5 w-full rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-amber-600 focus:outline-none"
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting}
              data-testid="submit-order-request-btn"
              className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100 hover:bg-stone-800 disabled:opacity-50"
            >
              {submitting ? 'Submitting...' : t.orderRequestsSection.submitRequest}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
