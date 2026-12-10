import { useCallback, useEffect, useState } from 'react';
import type { RestaurantTable } from '@rms/shared';
import { Copy, Download, Printer, RefreshCw } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';
import { useAuth } from '../../context/AuthContext';

interface TableQrPayload {
  tableId: string;
  tableNumber: string;
  qrToken: string;
  qrVersion: number;
  targetUrl: string;
  svg: string;
  pngDataUrl: string;
}

export function AdminQrSection({ focusTableId }: { focusTableId?: string | null }) {
  const { t } = useI18n();
  const { restaurant } = useAuth();
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [qrMap, setQrMap] = useState<Record<string, TableQrPayload>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [printSingleId, setPrintSingleId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ tables: RestaurantTable[] }>('/api/admin/tables');
      setTables(res.tables);
      const origin = encodeURIComponent(window.location.origin);
      const entries = await Promise.all(
        res.tables.map(async (tb) => {
          const qr = await apiRequest<TableQrPayload>(
            `/api/admin/tables/${tb.id}/qr?origin=${origin}`
          );
          return [tb.id, qr] as const;
        })
      );
      setQrMap(Object.fromEntries(entries));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load table QR codes');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function downloadFile(href: string, filename: string) {
    const a = document.createElement('a');
    a.href = href;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function handleDownloadSvg(table: RestaurantTable, qr: TableQrPayload) {
    const blob = new Blob([qr.svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    downloadFile(url, `table-${table.tableNumber}-qr.svg`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function handleRegenerate(table: RestaurantTable) {
    setError(null);
    try {
      await apiRequest(`/api/admin/tables/${table.id}/qr/regenerate`, { method: 'POST' });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to regenerate QR');
    }
  }

  function handlePrint(singleId: string | null) {
    setPrintSingleId(singleId);
    setTimeout(() => {
      window.print();
      setPrintSingleId(null);
    }, 50);
  }

  async function handleCopy(tableId: string, url: string) {
    await navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopiedId(tableId);
    setTimeout(() => setCopiedId(null), 1500);
  }

  return (
    <div className="space-y-5">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.qrCodes}</h2>
          <p className="text-xs text-stone-500">
            Cryptographic table QR codes. Editing table numbers in URLs is blocked; deactivated tables reject scans.
          </p>
        </div>
        {tables.some((tb) => tb.isActive) && (
          <button
            type="button"
            onClick={() => handlePrint(null)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100 transition hover:bg-stone-800"
          >
            <Printer className="h-4 w-4" />
            {t.printAllQr}
          </button>
        )}
      </div>

      {error && (
        <div className="no-print rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-500">
          Generating QR codes...
        </div>
      ) : tables.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
          Create tables first to generate QR codes.
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((table) => {
            const qr = qrMap[table.id];
            const isHighlighted = focusTableId === table.id;
            const hiddenInPrint = printSingleId !== null && printSingleId !== table.id;

            return (
              <div
                key={table.id}
                className={`qr-print-card rounded-2xl border bg-white p-5 shadow-xs ${
                  isHighlighted ? 'border-amber-500 ring-2 ring-amber-300/60' : 'border-stone-200'
                } ${hiddenInPrint ? 'print:hidden' : ''}`}
                data-testid={`qr-card-${table.tableNumber}`}
              >
                <div className="text-center">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-amber-800">
                    {restaurant?.restaurantName ?? 'Restaurant'}
                  </p>
                  <h3 className="font-display text-2xl font-bold text-stone-900">
                    Table {table.tableNumber}
                  </h3>
                  {table.label && <p className="text-xs text-stone-500">{table.label}</p>}
                  {!table.isActive && (
                    <span className="mt-1 inline-block rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-semibold text-rose-700">
                      Table Inactive — QR Blocked
                    </span>
                  )}
                </div>

                {qr && (
                  <div className="my-4 flex justify-center">
                    <div
                      className="h-44 w-44 rounded-2xl border border-stone-200 bg-white p-2 [&>svg]:h-full [&>svg]:w-full"
                      dangerouslySetInnerHTML={{ __html: qr.svg }}
                    />
                  </div>
                )}

                <p className="text-center text-[11px] text-stone-500">
                  Scan to view menu &amp; order · v{table.qrVersion}
                </p>

                {qr && (
                  <div className="no-print mt-4 space-y-2 border-t border-stone-100 pt-3">
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => downloadFile(qr.pngDataUrl, `table-${table.tableNumber}-qr.png`)}
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                      >
                        <Download className="h-3.5 w-3.5" />
                        PNG
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadSvg(table, qr)}
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-100"
                      >
                        <Download className="h-3.5 w-3.5" />
                        SVG
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePrint(table.id)}
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        {t.printQr}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopy(table.id, qr.targetUrl)}
                        className="inline-flex items-center justify-center gap-1 rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {copiedId === table.id ? 'Copied' : 'Copy Link'}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRegenerate(table)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t.regenerateQr}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
