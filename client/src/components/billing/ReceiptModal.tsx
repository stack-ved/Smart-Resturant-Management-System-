import type { ReceiptDocument } from '@rms/shared';
import { Download, Printer, Receipt, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import { downloadReceiptPdf } from '../../lib/receiptPdf';

interface Props {
  receipt: ReceiptDocument;
  onClose: () => void;
}

export function ReceiptModal({ receipt, onClose }: Props) {
  const { t } = useI18n();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-6 shadow-2xl space-y-5">
        <div className="no-print flex items-center justify-between border-b border-stone-100 pb-3">
          <div className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-amber-700" />
            <h2 className="font-display text-xl font-bold text-stone-900">
              {t.billing.receiptTitle}
            </h2>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-1 text-stone-500 hover:bg-stone-100">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="qr-print-card space-y-4 rounded-2xl border border-stone-200 bg-[#FAF7F2]/40 p-5 text-xs">
          <div className="text-center space-y-1 border-b border-stone-200 pb-3">
            {receipt.restaurant.logoUrl && (
              <img
                src={receipt.restaurant.logoUrl}
                alt={receipt.restaurant.name}
                className="mx-auto mb-1 h-12 w-12 rounded-xl object-cover"
              />
            )}
            <p className="font-display text-2xl font-bold text-stone-900">
              {receipt.restaurant.name}
            </p>
            {receipt.restaurant.address && (
              <p className="text-stone-500">{receipt.restaurant.address}</p>
            )}
            {receipt.restaurant.phone && (
              <p className="text-stone-500">
                {receipt.restaurant.phone}
                {receipt.restaurant.email ? ` · ${receipt.restaurant.email}` : ''}
              </p>
            )}
            {receipt.restaurant.receiptHeader && (
              <p className="pt-1 italic text-stone-600">{receipt.restaurant.receiptHeader}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-[11px] text-stone-600">
            <p>
              <strong className="text-stone-900">Receipt:</strong> {receipt.receiptNumber}
            </p>
            <p className="text-right">
              <strong className="text-stone-900">Bill:</strong> {receipt.billNumber}
            </p>
            <p>
              <strong className="text-stone-900">Table:</strong> {receipt.tableNumber}
            </p>
            <p className="text-right">{new Date(receipt.issuedAt).toLocaleString()}</p>
            <p>
              <strong className="text-stone-900">Guest:</strong> {receipt.customerName}
            </p>
            <p className="text-right">
              <strong className="text-stone-900">Orders:</strong> {receipt.orderNumbers.join(', ')}
            </p>
          </div>

          <div className="border-y border-stone-200 py-3 space-y-2">
            {receipt.items.map((item) => (
              <div key={item.id} className="space-y-0.5">
                <div className="flex justify-between font-semibold text-stone-900">
                  <span>
                    {item.quantity}× {item.itemNameEn}
                    {item.sizeName ? ` (${item.sizeName})` : ''}
                  </span>
                  <span>Rs. {item.lineTotal.toFixed(2)}</span>
                </div>
                <p className="text-[11px] text-stone-500">
                  @ Rs. {(item.unitPrice + item.addonsTotal).toFixed(2)}
                  {item.addons.length > 0
                    ? ` (+ ${item.addons.map((a) => a.nameEn).join(', ')})`
                    : ''}
                </p>
              </div>
            ))}
          </div>

          <div className="space-y-1 text-stone-700">
            <div className="flex justify-between">
              <span>{t.customer.subtotal}</span>
              <span>Rs. {receipt.subtotal.toFixed(2)}</span>
            </div>
            {receipt.discountAmount > 0 && (
              <div className="flex justify-between text-emerald-700">
                <span>{t.billing.discount}</span>
                <span>-Rs. {receipt.discountAmount.toFixed(2)}</span>
              </div>
            )}
            {receipt.serviceChargeAmount > 0 && (
              <div className="flex justify-between">
                <span>
                  {t.customer.serviceCharge} ({receipt.serviceChargePercent}%)
                </span>
                <span>Rs. {receipt.serviceChargeAmount.toFixed(2)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>
                {t.customer.vat} ({receipt.vatPercent}%)
              </span>
              <span>Rs. {receipt.vatAmount.toFixed(2)}</span>
            </div>
            <div className="flex justify-between border-t border-stone-200 pt-2 text-sm font-bold text-stone-900">
              <span>{t.customer.payableTotal}</span>
              <span>Rs. {receipt.totalAmount.toFixed(2)}</span>
            </div>
          </div>

          <div className="rounded-xl bg-white p-3 text-[11px] text-stone-600 space-y-0.5">
            <p>
              <strong className="text-stone-900">Method:</strong> {receipt.paymentMethod} ·{' '}
              <strong className="text-stone-900">Status:</strong> {receipt.paymentStatus}
            </p>
            {receipt.transactionReference && (
              <p>
                <strong className="text-stone-900">Ref:</strong> {receipt.transactionReference}
              </p>
            )}
          </div>

          {receipt.restaurant.receiptFooter && (
            <p className="text-center italic text-[11px] text-stone-500">
              {receipt.restaurant.receiptFooter}
            </p>
          )}
        </div>

        <div className="no-print flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => downloadReceiptPdf(receipt)}
            data-testid="download-receipt-pdf-btn"
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2.5 text-xs font-semibold text-amber-100 hover:bg-stone-800"
          >
            <Download className="h-4 w-4" />
            {t.billing.downloadPdf}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-stone-300 px-4 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
          >
            <Printer className="h-4 w-4" />
            {t.billing.printReceipt}
          </button>
        </div>
      </div>
    </div>
  );
}
