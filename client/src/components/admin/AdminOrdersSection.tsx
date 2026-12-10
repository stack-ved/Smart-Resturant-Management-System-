import { useCallback, useEffect, useState } from 'react';
import type {
  ChefWorkloadSummary,
  OrderActivityLogEntry,
  OrderStatus,
  PublicStaffProfile,
  StaffOrder,
} from '@rms/shared';
import { ChefHat, History, Search, UserCheck, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';

export function AdminOrdersSection() {
  const { t } = useI18n();
  const [orders, setOrders] = useState<StaffOrder[]>([]);
  const [workload, setWorkload] = useState<ChefWorkloadSummary[]>([]);
  const [chefs, setChefs] = useState<PublicStaffProfile[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [activityOrder, setActivityOrder] = useState<StaffOrder | null>(null);
  const [activityLogs, setActivityLogs] = useState<OrderActivityLogEntry[]>([]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());

      const [ordersRes, workRes, staffRes] = await Promise.all([
        apiRequest<{ orders: StaffOrder[] }>(`/api/admin/orders?${params.toString()}`),
        apiRequest<{ workload: ChefWorkloadSummary[] }>('/api/admin/kitchen/workload'),
        apiRequest<{ staff: PublicStaffProfile[] }>('/api/admin/staff'),
      ]);
      setOrders(ordersRes.orders);
      setWorkload(workRes.workload);
      setChefs(staffRes.staff.filter((s) => s.role === 'CHEF' && s.isActive));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load orders oversight');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleAssignChef(orderId: string, chefId: string) {
    if (!chefId) return;
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ order: StaffOrder }>(`/api/admin/orders/${orderId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ chefId }),
      });
      setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
      setFeedback(`Order ${res.order.orderNumber} assigned to ${res.order.assignedChefName}`);
      const workRes = await apiRequest<{ workload: ChefWorkloadSummary[] }>(
        '/api/admin/kitchen/workload'
      );
      setWorkload(workRes.workload);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reassign chef');
    }
  }

  async function openActivity(order: StaffOrder) {
    setActivityOrder(order);
    try {
      const res = await apiRequest<{ activity: OrderActivityLogEntry[] }>(
        `/api/admin/orders/${order.id}/activity`
      );
      setActivityLogs(res.activity);
    } catch {
      setActivityLogs([]);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-2xl font-bold text-stone-900">{t.orders} &amp; Kitchen Oversight</h2>
        <p className="text-xs text-stone-500">
          Monitor live kitchen workload, reassign chef ownership, inspect completed/rejected orders, and audit order activity history.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700">
          {feedback}
        </div>
      )}

      {/* Chef Workload */}
      {workload.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {workload.map((w) => (
            <div key={w.chefId} className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs">
              <div className="flex items-center gap-2">
                <ChefHat className="h-4 w-4 text-amber-700" />
                <p className="text-sm font-bold text-stone-900">{w.chefName}</p>
              </div>
              <div className="mt-2.5 grid grid-cols-4 gap-1 text-center text-[11px]">
                <div className="rounded-lg bg-stone-50 p-1.5">
                  <span className="block font-bold text-stone-900">{w.acceptedCount}</span>
                  <span className="text-stone-500">Acc</span>
                </div>
                <div className="rounded-lg bg-amber-50 p-1.5">
                  <span className="block font-bold text-amber-900">{w.preparingCount}</span>
                  <span className="text-amber-700">Prep</span>
                </div>
                <div className="rounded-lg bg-emerald-50 p-1.5">
                  <span className="block font-bold text-emerald-900">{w.readyCount}</span>
                  <span className="text-emerald-700">Ready</span>
                </div>
                <div className="rounded-lg bg-stone-100 p-1.5">
                  <span className="block font-bold text-stone-900">{w.completedTodayCount}</span>
                  <span className="text-stone-500">Done</span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order #, customer, table..."
            className="w-full rounded-xl border border-stone-300 bg-white py-2 pl-9 pr-3 text-xs"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
        >
          <option value="ALL">All Statuses</option>
          {(['NEW', 'ACCEPTED', 'PREPARING', 'READY', 'SERVED', 'COMPLETED', 'REJECTED', 'CANCELLED'] as OrderStatus[]).map(
            (st) => (
              <option key={st} value={st}>
                {t.orderStatus[st]}
              </option>
            )
          )}
        </select>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-500">
          Loading orders...
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
          No orders match your filter.
        </div>
      ) : (
        <div className="space-y-3">
          {orders.map((order) => {
            const canReassign =
              order.status !== 'COMPLETED' &&
              order.status !== 'REJECTED' &&
              order.status !== 'CANCELLED';

            return (
              <div
                key={order.id}
                className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg bg-[#1C1917] px-2 py-0.5 text-xs font-bold text-amber-200">
                        Table {order.tableNumber}
                      </span>
                      <span className="text-sm font-bold text-stone-900">{order.orderNumber}</span>
                      <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-bold text-stone-800">
                        {t.orderStatus[order.status]}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-stone-500">
                      {order.customerName} ({order.customerPhone}) · Rs. {order.totalAmount.toFixed(2)}
                      {order.servedByStaffName ? ` · Served by ${order.servedByStaffName}` : ''}
                    </p>
                    {order.rejectionReason && (
                      <p className="mt-1 text-xs font-medium text-rose-700">
                        Rejection reason: {order.rejectionReason}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canReassign && chefs.length > 0 && (
                      <div className="inline-flex items-center gap-1.5">
                        <UserCheck className="h-3.5 w-3.5 text-amber-700" />
                        <select
                          aria-label={`Assign chef for ${order.orderNumber}`}
                          value={order.assignedChefId ?? ''}
                          onChange={(e) => handleAssignChef(order.id, e.target.value)}
                          className="rounded-xl border border-stone-300 bg-stone-50 px-2.5 py-1.5 text-xs font-medium"
                        >
                          <option value="">Unassigned</option>
                          {chefs.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.fullName}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => openActivity(order)}
                      className="inline-flex items-center gap-1 rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                    >
                      <History className="h-3.5 w-3.5" />
                      History
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activityOrder && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <div>
                <h3 className="font-display text-xl font-bold text-stone-900">
                  Order Activity: {activityOrder.orderNumber}
                </h3>
                <p className="text-xs text-stone-500">Table {activityOrder.tableNumber}</p>
              </div>
              <button type="button" onClick={() => setActivityOrder(null)}>
                <X className="h-5 w-5 text-stone-500" />
              </button>
            </div>
            <div className="space-y-2.5">
              {activityLogs.map((log) => (
                <div key={log.id} className="rounded-xl border border-stone-100 bg-stone-50 p-3 text-xs">
                  <div className="flex justify-between font-semibold text-stone-900">
                    <span>{log.action}</span>
                    <span className="text-[11px] font-normal text-stone-500">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-stone-600">
                    Actor: {log.actorName} ({log.actorType})
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
