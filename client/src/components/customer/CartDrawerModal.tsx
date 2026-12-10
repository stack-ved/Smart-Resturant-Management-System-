import React, { useState } from 'react';
import { calculateBillTotals, roundMoney } from '@rms/shared';
import { Minus, Plus, ShoppingBag, Trash2, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { getCartLineTotal, getCartLineUnitPrice, type CustomerCartItem } from './types';

interface Props {
  items: CustomerCartItem[];
  billingConfig: {
    vatPercent: number;
    serviceChargeEnabled: boolean;
    serviceChargePercent: number;
  };
  initialName: string;
  initialPhone: string;
  onClose: () => void;
  onUpdateQty: (cartLineId: string, delta: number) => void;
  onRemoveItem: (cartLineId: string) => void;
  onSubmitOrder: (guest: { customerName: string; customerPhone: string }) => Promise<void>;
}

export function CartDrawerModal({
  items,
  billingConfig,
  initialName,
  initialPhone,
  onClose,
  onUpdateQty,
  onRemoveItem,
  onSubmitOrder,
}: Props) {
  const { language, t } = useI18n();
  const [customerName, setCustomerName] = useState(initialName);
  const [customerPhone, setCustomerPhone] = useState(initialPhone);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subtotal = roundMoney(items.reduce((sum, item) => sum + getCartLineTotal(item), 0));
  const totals = calculateBillTotals({
    subtotal,
    vatPercent: billingConfig.vatPercent,
    serviceChargeEnabled: billingConfig.serviceChargeEnabled,
    serviceChargePercent: billingConfig.serviceChargePercent,
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (customerName.trim().length < 2) {
      setError('Please enter your name (at least 2 characters)');
      return;
    }
    if (!/^[+\d\s()-]{7,20}$/.test(customerPhone.trim())) {
      setError('Please enter a valid phone number');
      return;
    }
    setSubmitting(true);
    try {
      await onSubmitOrder({
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to place order');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-stone-950/50 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-stone-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-5 w-5 text-amber-700" />
            <h2 className="font-display text-2xl font-bold text-stone-900">{t.customer.cart}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cart"
            className="rounded-full p-1.5 text-stone-500 hover:bg-stone-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-sm text-stone-500">{t.customer.emptyCart}</div>
          ) : (
            <>
              <div className="space-y-3">
                {items.map((item) => {
                  const name =
                    language === 'ne' && item.menuItem.nameNe
                      ? item.menuItem.nameNe
                      : item.menuItem.nameEn;
                  return (
                    <div
                      key={item.cartLineId}
                      className="rounded-2xl border border-stone-200 bg-stone-50/70 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-stone-900 text-sm">{name}</p>
                          <p className="text-[11px] text-stone-500">
                            Rs. {getCartLineUnitPrice(item).toFixed(2)} each
                            {item.sizeName ? ` · ${item.sizeName}` : ''}
                            {item.spiceLevel ? ` · ${t.customer.spice[item.spiceLevel]}` : ''}
                          </p>
                          {item.addonSnapshots.length > 0 && (
                            <p className="mt-0.5 text-[11px] text-stone-600">
                              +{' '}
                              {item.addonSnapshots
                                .map((a) => (language === 'ne' && a.nameNe ? a.nameNe : a.nameEn))
                                .join(', ')}
                            </p>
                          )}
                          {item.specialInstructions && (
                            <p className="mt-1 italic text-[11px] text-amber-800">
                              “{item.specialInstructions}”
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemoveItem(item.cartLineId)}
                          className="text-stone-400 hover:text-rose-600"
                          aria-label="Remove item"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="mt-3 flex items-center justify-between">
                        <div className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white px-2 py-0.5">
                          <button
                            type="button"
                            onClick={() => onUpdateQty(item.cartLineId, -1)}
                            className="p-1 text-stone-700"
                          >
                            <Minus className="h-3.5 w-3.5" />
                          </button>
                          <span className="w-5 text-center text-xs font-bold">{item.quantity}</span>
                          <button
                            type="button"
                            onClick={() => onUpdateQty(item.cartLineId, 1)}
                            className="p-1 text-stone-700"
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <span className="text-sm font-bold text-stone-900">
                          Rs. {getCartLineTotal(item).toFixed(2)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-stone-200 bg-white p-4 text-xs space-y-1.5">
                <div className="flex justify-between text-stone-600">
                  <span>{t.customer.subtotal}</span>
                  <span>Rs. {totals.subtotal.toFixed(2)}</span>
                </div>
                {billingConfig.serviceChargeEnabled && (
                  <div className="flex justify-between text-stone-600">
                    <span>
                      {t.customer.serviceCharge} ({billingConfig.serviceChargePercent}%)
                    </span>
                    <span>Rs. {totals.serviceChargeAmount.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between text-stone-600">
                  <span>
                    {t.customer.vat} ({billingConfig.vatPercent}%)
                  </span>
                  <span>Rs. {totals.vatAmount.toFixed(2)}</span>
                </div>
                <div className="flex justify-between border-t border-stone-100 pt-2 text-sm font-bold text-stone-900">
                  <span>{t.customer.payableTotal}</span>
                  <span data-testid="cart-payable-total">Rs. {totals.totalAmount.toFixed(2)}</span>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                  {t.customer.guestDetails}
                </h3>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <input
                    type="text"
                    required
                    placeholder={t.customer.guestName}
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-amber-600 focus:outline-none"
                    data-testid="guest-name-input"
                  />
                  <input
                    type="tel"
                    required
                    placeholder={t.customer.guestPhone}
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    className="rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-amber-600 focus:outline-none"
                    data-testid="guest-phone-input"
                  />
                </div>

                {error && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  data-testid="place-order-submit"
                  className="w-full rounded-xl bg-[#1C1917] px-4 py-3 text-sm font-semibold text-amber-100 shadow-md transition hover:bg-stone-800 disabled:opacity-50"
                >
                  {submitting
                    ? t.customer.placingOrder
                    : `${t.customer.placeOrder} · Rs. ${totals.totalAmount.toFixed(2)}`}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
