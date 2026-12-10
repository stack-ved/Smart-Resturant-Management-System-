import { useEffect, useState } from 'react';
import type { AuditLogEntry, OwnerOverviewMetrics } from '@rms/shared';
import {
  Activity,
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Clock,
  Layers,
  ShoppingBag,
  Star,
  Users,
  Utensils,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { offlineDb } from '../../lib/offlineDb';
import { isNetworkConnectivityError } from '../../lib/syncEngine';
import { useI18n } from '../../context/I18nContext';
import { useNetwork } from '../../context/NetworkContext';

interface Props {
  onNavigate: (
    tab:
      | 'settings'
      | 'staff'
      | 'tables'
      | 'qr'
      | 'audit'
      | 'inventory'
      | 'reports'
      | 'requests'
  ) => void;
}

export function AdminOverviewSection({ onNavigate }: Props) {
  const { t } = useI18n();
  const { reportOfflineError } = useNetwork();
  const [metrics, setMetrics] = useState<OwnerOverviewMetrics | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function loadOverview() {
    setLoading(true);
    setError(null);
    try {
      const [m, a] = await Promise.all([
        apiRequest<OwnerOverviewMetrics>('/api/admin/overview'),
        apiRequest<{ logs: AuditLogEntry[] }>('/api/audit-logs?limit=6'),
      ]);
      setMetrics(m);
      setLogs(a.logs);
      await offlineDb.adminOverview
        .put({ ...m, id: 'default', updatedAt: new Date().toISOString() })
        .catch(() => undefined);
    } catch (err) {
      if (isNetworkConnectivityError(err) || !navigator.onLine) {
        reportOfflineError();
        const cached = await offlineDb.adminOverview.get('default').catch(() => undefined);
        if (cached) {
          setMetrics(cached);
          return;
        }
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load dashboard overview');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadOverview();
  }, []);

  if (loading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div key={idx} className="h-28 animate-pulse rounded-2xl border border-stone-200 bg-white/80 p-5" />
        ))}
      </div>
    );
  }

  if (error || !metrics) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
        <p>{error ?? 'Unable to load metrics'}</p>
        <button
          type="button"
          onClick={loadOverview}
          className="mt-3 rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  const cards = [
    { label: t.metrics.totalOrders, value: String(metrics.totalOrders), icon: ShoppingBag, tone: 'bg-stone-100 text-stone-800' },
    { label: t.metrics.activeOrders, value: String(metrics.activeOrders), icon: Clock, tone: 'bg-amber-100 text-amber-800' },
    { label: t.metrics.completedOrders, value: String(metrics.completedOrders), icon: CheckCircle2, tone: 'bg-emerald-100 text-emerald-800' },
    {
      label: t.metrics.occupiedTables,
      value: `${metrics.occupiedTables} / ${metrics.totalActiveTables}`,
      icon: Utensils,
      tone: 'bg-sky-100 text-sky-800',
    },
    { label: t.metrics.availableTables, value: String(metrics.availableTables), icon: Layers, tone: 'bg-emerald-100 text-emerald-800' },
    {
      label: t.metrics.todayRevenue,
      value: `Rs. ${metrics.todayRevenue.toFixed(2)}`,
      icon: Banknote,
      tone: 'bg-amber-100 text-amber-900',
    },
    {
      label: t.metrics.pendingPayments,
      value: `Rs. ${metrics.pendingPayments.toFixed(2)}`,
      icon: Activity,
      tone: 'bg-orange-100 text-orange-800',
    },
    {
      label: t.metrics.receivedPayments,
      value: `Rs. ${metrics.receivedPayments.toFixed(2)}`,
      icon: Banknote,
      tone: 'bg-emerald-100 text-emerald-800',
    },
    {
      label: t.metrics.lowStock,
      value: String(metrics.lowStockIngredients),
      icon: AlertTriangle,
      tone: metrics.lowStockIngredients > 0 ? 'bg-rose-100 text-rose-800' : 'bg-stone-100 text-stone-700',
    },
    {
      label: t.metrics.customerRating,
      value: metrics.averageRating !== null ? `${metrics.averageRating} / 5 (${metrics.totalReviews})` : 'No reviews yet',
      icon: Star,
      tone: 'bg-amber-50 text-amber-700',
    },
  ];

  return (
    <div className="space-y-6">
      {metrics.lowStockIngredients > 0 && (
        <div
          data-testid="overview-low-stock-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <span className="font-semibold">
              {metrics.lowStockIngredients} {t.metrics.lowStock} — {t.inventorySection.lowStockBanner}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('inventory')}
            className="rounded-xl border border-rose-300 bg-white px-3 py-1 font-semibold text-rose-800 hover:bg-rose-100"
          >
            {t.inventory}
          </button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-2xl border border-stone-200/90 bg-white p-4 shadow-xs transition hover:border-amber-300"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-stone-500">{card.label}</p>
                <span className={`flex h-8 w-8 items-center justify-center rounded-xl ${card.tone}`}>
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <p className="mt-3 text-xl font-bold tracking-tight text-stone-900">{card.value}</p>
            </div>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold text-stone-900">Quick Operations</h2>
            <Users className="h-4 w-4 text-amber-700" />
          </div>
          <p className="mt-1 text-xs text-stone-500">
            Active Staff: {metrics.activeStaffCount} / {metrics.totalStaffCount} · Merged Tables: {metrics.mergedTables}
          </p>
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold text-stone-800 transition hover:border-amber-400 hover:bg-amber-50/60"
            >
              {t.settings}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('staff')}
              className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold text-stone-800 transition hover:border-amber-400 hover:bg-amber-50/60"
            >
              {t.staff}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('tables')}
              className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold text-stone-800 transition hover:border-amber-400 hover:bg-amber-50/60"
            >
              {t.tables}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('qr')}
              className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold text-stone-800 transition hover:border-amber-400 hover:bg-amber-50/60"
            >
              {t.qrCodes}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('inventory')}
              className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold text-stone-800 transition hover:border-amber-400 hover:bg-amber-50/60"
            >
              {t.inventory}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-left text-xs font-semibold text-stone-800 transition hover:border-amber-400 hover:bg-amber-50/60"
            >
              {t.reports}
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-xl font-bold text-stone-900">Recent Audit Activity</h2>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="text-xs font-semibold text-amber-800 hover:underline"
            >
              View all
            </button>
          </div>

          {logs.length === 0 ? (
            <p className="mt-4 text-xs text-stone-500">No audit entries recorded yet.</p>
          ) : (
            <div className="mt-3 divide-y divide-stone-100">
              {logs.map((log) => (
                <div key={log.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                  <div>
                    <span className="font-semibold text-stone-900">{log.action}</span>
                    <span className="ml-2 text-stone-500">
                      {log.actorName ?? 'System'} ({log.actorRole ?? 'SYSTEM'})
                    </span>
                  </div>
                  <span className="text-[11px] text-stone-400">
                    {new Date(log.createdAt).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
