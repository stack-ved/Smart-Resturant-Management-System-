import React, { useCallback, useEffect, useRef, useState } from 'react';
import { io as createSocket } from 'socket.io-client';
import {
  calculateBillTotals,
  roundMoney,
  type FoodCategory,
  type MenuItem,
  type NotificationRecord,
  type StaffOrder,
  type WaiterOverviewMetrics,
} from '@rms/shared';
import {
  BellRing,
  CheckCircle2,
  ClipboardList,
  FileEdit,
  GitMerge,
  LayoutGrid,
  Plus,
  Search,
  ShoppingBag,
  Table2,
  UserCheck,
  Utensils,
} from 'lucide-react';
import { TopBar } from '../components/TopBar';
import { StaffLoginCard } from '../components/StaffLoginCard';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import { useNetwork } from '../context/NetworkContext';
import { apiRequest, ApiError } from '../lib/api';
import { getMetaValue, offlineDb, setMetaValue } from '../lib/offlineDb';
import { isNetworkConnectivityError } from '../lib/syncEngine';
import { playAlertChime } from '../lib/sound';
import { CustomizeDishModal } from '../components/customer/CustomizeDishModal';
import {
  getCartLineTotal,
  getCartLineUnitPrice,
  type CustomerCartItem,
} from '../components/customer/types';
import { OrderRequestsPanel } from '../components/staff/OrderRequestsPanel';

interface WaiterTableRow {
  id: string;
  tableNumber: string;
  label: string;
  capacity: number;
  status: 'AVAILABLE' | 'OCCUPIED' | 'RESERVED' | 'MERGED';
  mergedIntoTableId: string | null;
  mergedIntoTableNumber: string | null;
  assignedWaiterId: string | null;
  assignedWaiterName: string | null;
  activeOrderCount: number;
  upcomingReservation?: {
    id: string;
    reservationNumber: string;
    customerName: string;
    reservationDate: string;
    reservationTime: string;
    guestCount: number;
    checkedInAt: string | null;
  } | null;
}

interface WaiterMenuResponse {
  menuVersion?: number;
  categories: FoodCategory[];
  items: MenuItem[];
  billingConfig: {
    vatPercent: number;
    serviceChargeEnabled: boolean;
    serviceChargePercent: number;
  };
}

type WaiterTab = 'overview' | 'orders' | 'requests' | 'take_order' | 'tables';

export function WaiterPortalPage() {
  const { session, loading } = useAuth();
  const { t } = useI18n();
  const { isOnline, enqueueMutation, reportOfflineError } = useNetwork();

  const [activeTab, setActiveTab] = useState<WaiterTab>('overview');
  const [metrics, setMetrics] = useState<WaiterOverviewMetrics | null>(null);
  const [orders, setOrders] = useState<StaffOrder[]>([]);
  const [tables, setTables] = useState<WaiterTableRow[]>([]);
  const [menu, setMenu] = useState<WaiterMenuResponse | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [readyAlertBanner, setReadyAlertBanner] = useState<string | null>(null);

  // Proxy order form state
  const [selectedTableId, setSelectedTableId] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [menuSearch, setMenuSearch] = useState('');
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [cart, setCart] = useState<CustomerCartItem[]>([]);
  const [submittingOrder, setSubmittingOrder] = useState(false);

  // Table merge/separate request modal
  const [mergeParentId, setMergeParentId] = useState('');
  const [mergeNote, setMergeNote] = useState('');
  const [mergeType, setMergeType] = useState<'MERGE' | 'SEPARATE'>('MERGE');
  const [showMergeRequest, setShowMergeRequest] = useState(false);

  // Checkout request modal state
  const [showCheckout, setShowCheckout] = useState(false);
  const [checkoutTableId, setCheckoutTableId] = useState('');
  const [checkoutBillType, setCheckoutBillType] = useState<'INDIVIDUAL' | 'COMBINED_TABLE'>('INDIVIDUAL');
  const [checkoutOrderIds, setCheckoutOrderIds] = useState<string[]>([]);
  const [checkoutNote, setCheckoutNote] = useState('');

  const seenReadyIdsRef = useRef<Set<string>>(new Set());
  const mutationIdRef = useRef<string | null>(null);

  const authorized =
    session &&
    (session.staff.role === 'WAITER' ||
      session.staff.role === 'OWNER' ||
      session.staff.role === 'ADMIN');

  const loadAll = useCallback(async () => {
    setDataLoading(true);
    setError(null);
    try {
      const [m, o, tb, mn] = await Promise.all([
        apiRequest<WaiterOverviewMetrics>('/api/waiter/overview'),
        apiRequest<{ orders: StaffOrder[] }>('/api/waiter/orders'),
        apiRequest<{ tables: WaiterTableRow[] }>('/api/waiter/tables'),
        apiRequest<WaiterMenuResponse>('/api/waiter/menu'),
      ]);
      setMetrics(m);
      setOrders(o.orders);
      setTables(tb.tables);
      setMenu(mn);
      const nowIso = new Date().toISOString();
      await Promise.all([
        setMetaValue('waiter_overview', m).catch(() => undefined),
        o.orders.length > 0 ? offlineDb.staffOrders.bulkPut(o.orders).catch(() => undefined) : Promise.resolve(),
        offlineDb.tablesSnapshot
          .put({ scopeKey: 'waiter_tables', tables: tb.tables, updatedAt: nowIso })
          .catch(() => undefined),
        offlineDb.menuSnapshots
          .put({
            key: 'waiter',
            menuVersion: Number(mn.menuVersion ?? 1),
            categories: mn.categories,
            items: mn.items,
            billingConfig: mn.billingConfig,
            updatedAt: nowIso,
          })
          .catch(() => undefined),
      ]);
      if (!selectedTableId && tb.tables.length > 0) {
        const firstEligible = tb.tables.find((x) => x.status !== 'MERGED') ?? tb.tables[0];
        setSelectedTableId(firstEligible.id);
      }
      for (const ord of o.orders) {
        if (ord.status === 'READY') {
          seenReadyIdsRef.current.add(ord.id);
        }
      }
    } catch (err) {
      if (isNetworkConnectivityError(err) || !navigator.onLine) {
        reportOfflineError();
        const [cachedMetrics, cachedOrders, cachedTables, cachedMenu] = await Promise.all([
          getMetaValue<WaiterOverviewMetrics>('waiter_overview'),
          offlineDb.staffOrders.toArray().catch(() => [] as StaffOrder[]),
          offlineDb.tablesSnapshot.get('waiter_tables').catch(() => undefined),
          offlineDb.menuSnapshots.get('waiter').catch(() => undefined),
        ]);
        if (cachedMetrics) setMetrics(cachedMetrics);
        if (cachedOrders.length > 0) setOrders(cachedOrders);
        if (cachedTables?.tables?.length) {
          const list = cachedTables.tables as WaiterTableRow[];
          setTables(list);
          if (!selectedTableId) {
            const firstEligible = list.find((x) => x.status !== 'MERGED') ?? list[0];
            setSelectedTableId(firstEligible.id);
          }
        }
        if (cachedMenu) {
          setMenu({
            menuVersion: cachedMenu.menuVersion,
            categories: cachedMenu.categories,
            items: cachedMenu.items,
            billingConfig: cachedMenu.billingConfig,
          });
        }
      } else {
        setError(err instanceof ApiError ? err.message : 'Failed to load waiter workspace');
      }
    } finally {
      setDataLoading(false);
    }
  }, [reportOfflineError, selectedTableId]);

  useEffect(() => {
    if (!authorized) return;
    loadAll();
  }, [authorized, loadAll]);

  useEffect(() => {
    if (!authorized) return;
    const socket = createSocket({ withCredentials: true });

    socket.on('order:created', (incoming: StaffOrder) => {
      setOrders((prev) => (prev.some((o) => o.id === incoming.id) ? prev : [incoming, ...prev]));
      apiRequest<WaiterOverviewMetrics>('/api/waiter/overview').then(setMetrics).catch(() => undefined);
    });

    socket.on('order:updated', (incoming: StaffOrder) => {
      setOrders((prev) => {
        const idx = prev.findIndex((o) => o.id === incoming.id);
        if (idx === -1) return [incoming, ...prev];
        const next = [...prev];
        next[idx] = incoming;
        return next;
      });
      if (incoming.status === 'READY' && !seenReadyIdsRef.current.has(incoming.id)) {
        seenReadyIdsRef.current.add(incoming.id);
        setReadyAlertBanner(
          `Order ${incoming.orderNumber} for Table ${incoming.tableNumber} is READY to serve!`
        );
        playAlertChime('ready_order');
      }
      apiRequest<WaiterOverviewMetrics>('/api/waiter/overview').then(setMetrics).catch(() => undefined);
    });

    socket.on('tables:updated', () => {
      apiRequest<{ tables: WaiterTableRow[] }>('/api/waiter/tables')
        .then((r) => setTables(r.tables))
        .catch(() => undefined);
    });

    socket.on('connect', () => {
      loadAll();
    });

    function onSyncApplied() {
      void loadAll();
    }
    window.addEventListener('rms:sync-applied', onSyncApplied);

    return () => {
      window.removeEventListener('rms:sync-applied', onSyncApplied);
      socket.disconnect();
    };
  }, [authorized, loadAll]);

  async function handleMarkServed(order: StaffOrder) {
    setError(null);
    setFeedback(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'order',
        entityId: order.id,
        operation: 'WAITER_MARK_SERVED',
        payload: { expectedVersion: order.version },
        actorType: 'STAFF',
        actorId: session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
        expectedVersion: order.version,
      });
      setFeedback(`Order ${order.orderNumber} queued (${t.offlineSync.queuedBadge})`);
      return;
    }
    try {
      const res = await apiRequest<{ order: StaffOrder }>(`/api/waiter/orders/${order.id}/serve`, {
        method: 'POST',
        body: JSON.stringify({ clientMutationId: mutationId, expectedVersion: order.version }),
      });
      setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
      void offlineDb.staffOrders.put(res.order).catch(() => undefined);
      setFeedback(`Order ${order.orderNumber} marked as served`);
      const m = await apiRequest<WaiterOverviewMetrics>('/api/waiter/overview');
      setMetrics(m);
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'order',
          entityId: order.id,
          operation: 'WAITER_MARK_SERVED',
          payload: { expectedVersion: order.version },
          actorType: 'STAFF',
          actorId: session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          expectedVersion: order.version,
        });
        setFeedback(`Order ${order.orderNumber} queued (${t.offlineSync.queuedBadge})`);
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Unable to mark order served');
    }
  }

  async function handleSubmitProxyOrder(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (!selectedTableId) {
      setError('Please select a table');
      return;
    }
    if (cart.length === 0) {
      setError('Add at least one menu item');
      return;
    }

    if (!mutationIdRef.current) {
      mutationIdRef.current = crypto.randomUUID();
    }
    const mutationId = mutationIdRef.current;

    const expectedItems = cart.map((c) => ({
      menuItemId: c.menuItem.id,
      expectedUnitPrice: getCartLineUnitPrice(c),
      expectedAddonsTotal: roundMoney(c.addonSnapshots.reduce((s, a) => s + a.price, 0)),
      expectedLineTotal: getCartLineTotal(c),
    }));
    const payload = {
      tableId: selectedTableId,
      clientMutationId: mutationId,
      expectedMenuVersion: menu?.menuVersion ?? 1,
      expectedItems,
      customerName: guestName.trim(),
      customerPhone: guestPhone.trim(),
      items: cart.map((c) => ({
        menuItemId: c.menuItem.id,
        sizeId: c.sizeId,
        spiceLevel: c.spiceLevel,
        addonIds: c.addonIds,
        quantity: c.quantity,
        specialInstructions: c.specialInstructions,
      })),
    };

    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'order',
        entityId: mutationId,
        operation: 'WAITER_ORDER_CREATE',
        payload,
        actorType: 'STAFF',
        actorId: session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
        menuVersion: menu?.menuVersion ?? 1,
      });
      mutationIdRef.current = null;
      setCart([]);
      setGuestName('');
      setGuestPhone('');
      setActiveTab('orders');
      setFeedback(t.offlineSync.notConfirmedNotice);
      return;
    }

    setSubmittingOrder(true);
    try {
      const res = await apiRequest<{ order: StaffOrder }>('/api/waiter/orders', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      mutationIdRef.current = null;
      setCart([]);
      setGuestName('');
      setGuestPhone('');
      setOrders((prev) => [res.order, ...prev]);
      void offlineDb.staffOrders.put(res.order).catch(() => undefined);
      setFeedback(`Order ${res.order.orderNumber} sent to kitchen!`);
      setActiveTab('orders');
      const [m, tb] = await Promise.all([
        apiRequest<WaiterOverviewMetrics>('/api/waiter/overview'),
        apiRequest<{ tables: WaiterTableRow[] }>('/api/waiter/tables'),
      ]);
      setMetrics(m);
      setTables(tb.tables);
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'order',
          entityId: mutationId,
          operation: 'WAITER_ORDER_CREATE',
          payload,
          actorType: 'STAFF',
          actorId: session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          menuVersion: menu?.menuVersion ?? 1,
        });
        mutationIdRef.current = null;
        setCart([]);
        setGuestName('');
        setGuestPhone('');
        setActiveTab('orders');
        setFeedback(t.offlineSync.notConfirmedNotice);
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to submit order');
    } finally {
      setSubmittingOrder(false);
    }
  }

  async function handleTableOccupancy(tableId: string, status: 'AVAILABLE' | 'OCCUPIED' | 'RESERVED') {
    setError(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'restaurant_table',
        entityId: tableId,
        operation: 'WAITER_TABLE_OCCUPANCY',
        payload: { status },
        actorType: 'STAFF',
        actorId: session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
      });
      setFeedback(`Table status update queued (${t.offlineSync.queuedBadge})`);
      return;
    }
    try {
      await apiRequest(`/api/waiter/tables/${tableId}/occupancy`, {
        method: 'PATCH',
        body: JSON.stringify({ status, clientMutationId: mutationId }),
      });
      await loadAll();
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'restaurant_table',
          entityId: tableId,
          operation: 'WAITER_TABLE_OCCUPANCY',
          payload: { status },
          actorType: 'STAFF',
          actorId: session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
        });
        setFeedback(`Table status update queued (${t.offlineSync.queuedBadge})`);
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to update table status');
    }
  }

  async function handleAssignTableToMe(tableId: string) {
    setError(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'restaurant_table',
        entityId: tableId,
        operation: 'WAITER_TABLE_ASSIGN',
        payload: { waiterId: session?.staff.id ?? null },
        actorType: 'STAFF',
        actorId: session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
      });
      setFeedback(`Table assignment queued (${t.offlineSync.queuedBadge})`);
      return;
    }
    try {
      await apiRequest(`/api/waiter/tables/${tableId}/assign-waiter`, {
        method: 'POST',
        body: JSON.stringify({ clientMutationId: mutationId }),
      });
      setFeedback('Table assigned to you');
      await loadAll();
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'restaurant_table',
          entityId: tableId,
          operation: 'WAITER_TABLE_ASSIGN',
          payload: { waiterId: session?.staff.id ?? null },
          actorType: 'STAFF',
          actorId: session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
        });
        setFeedback(`Table assignment queued (${t.offlineSync.queuedBadge})`);
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to assign table');
    }
  }

  async function handleReservationCheckIn(reservationId: string, tableNumber: string) {
    setError(null);
    try {
      await apiRequest(`/api/waiter/reservations/${reservationId}/check-in`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setFeedback(`Checked in arriving reservation at Table ${tableNumber}`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to check in reservation');
    }
  }

  async function handleSubmitMergeRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!mergeParentId) return;
    setError(null);
    const mutationId = crypto.randomUUID();
    const payload = {
      requestType: mergeType,
      parentTableId: mergeParentId,
      childTableIds: [],
      note: mergeNote.trim(),
      clientMutationId: mutationId,
    };
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'restaurant_table',
        entityId: mergeParentId,
        operation: 'WAITER_MERGE_REQUEST',
        payload,
        actorType: 'STAFF',
        actorId: session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
      });
      setShowMergeRequest(false);
      setMergeNote('');
      setFeedback(`Table merge/separate request queued (${t.offlineSync.queuedBadge})`);
      return;
    }
    try {
      await apiRequest('/api/waiter/tables/merge-request', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setShowMergeRequest(false);
      setMergeNote('');
      setFeedback('Table merge/separate request sent to Owner/Admin');
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'restaurant_table',
          entityId: mergeParentId,
          operation: 'WAITER_MERGE_REQUEST',
          payload,
          actorType: 'STAFF',
          actorId: session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
        });
        setShowMergeRequest(false);
        setMergeNote('');
        setFeedback(`Table merge/separate request queued (${t.offlineSync.queuedBadge})`);
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Failed to send request');
    }
  }

  async function handleSubmitCheckoutRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!checkoutTableId || checkoutOrderIds.length === 0) return;
    setError(null);
    setFeedback(null);
    if (!isOnline || !navigator.onLine) {
      setError(t.offlineSync.financialBlockedOffline);
      return;
    }
    try {
      const res = await apiRequest<{ bill: { billNumber: string; totalAmount: number } }>(
        '/api/waiter/checkout-request',
        {
          method: 'POST',
          body: JSON.stringify({
            billType: checkoutBillType,
            tableId: checkoutTableId,
            orderIds: checkoutOrderIds,
            note: checkoutNote.trim(),
          }),
        }
      );
      setShowCheckout(false);
      setCheckoutOrderIds([]);
      setCheckoutNote('');
      setFeedback(
        `Checkout requested: ${res.bill.billNumber} (Rs. ${res.bill.totalAmount.toFixed(2)}). Owner/Admin notified.`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to request checkout');
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle={t.waiterPortal} />
        <div className="p-8 text-center text-sm text-stone-500">Loading...</div>
      </div>
    );
  }

  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle={t.waiterPortal} />
        <main className="mx-auto max-w-2xl px-4 py-6 sm:px-6">
          <StaffLoginCard
            portal="WAITER"
            title={t.waiterPortal}
            subtitle="Mobile-first Waiter PIN Sign-In"
          />
        </main>
      </div>
    );
  }

  const readyOrders = orders.filter((o) => o.status === 'READY');
  const activeOrders = orders.filter((o) =>
    ['NEW', 'ACCEPTED', 'PREPARING', 'READY'].includes(o.status)
  );
  const servedOrders = orders.filter((o) => o.status === 'SERVED' || o.status === 'COMPLETED');
  const rejectedOrders = orders.filter((o) => o.status === 'REJECTED');

  const cartSubtotal = roundMoney(cart.reduce((sum, c) => sum + getCartLineTotal(c), 0));
  const cartTotals = menu
    ? calculateBillTotals({
        subtotal: cartSubtotal,
        vatPercent: menu.billingConfig.vatPercent,
        serviceChargeEnabled: menu.billingConfig.serviceChargeEnabled,
        serviceChargePercent: menu.billingConfig.serviceChargePercent,
      })
    : null;

  const filteredMenuItems = (menu?.items ?? []).filter((it) => {
    if (!menuSearch.trim()) return true;
    const q = menuSearch.toLowerCase();
    return it.nameEn.toLowerCase().includes(q) || it.nameNe.toLowerCase().includes(q);
  });

  return (
    <div className="min-h-screen bg-[#FAF7F2] pb-20">
      <TopBar
        portalTitle={t.waiterPortal}
        onNavigateNotification={(n: NotificationRecord) => {
          if (n.entityType === 'order_request') setActiveTab('requests');
          else if (n.entityType === 'order') setActiveTab('orders');
          else if (n.entityType === 'reservation') setActiveTab('tables');
        }}
      />

      <main className="mx-auto max-w-3xl px-4 py-4 sm:px-6 space-y-4">
        {!isOnline && (
          <div
            data-testid="waiter-offline-banner"
            className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-950"
          >
            {t.offlineSync.otherDeviceWarning}
          </div>
        )}

        {/* Ready-to-Serve Alert Banner */}
        {(readyAlertBanner || readyOrders.length > 0) && (
          <div
            className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-400 bg-emerald-50 px-4 py-3 text-xs font-bold text-emerald-950 shadow-xs"
            data-testid="waiter-ready-alert"
          >
            <span className="inline-flex items-center gap-2">
              <BellRing className="h-4 w-4 text-emerald-700" />
              {readyAlertBanner ?? `${readyOrders.length} order(s) READY to serve!`}
            </span>
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className="rounded-xl bg-emerald-700 px-3 py-1 text-white"
            >
              View
            </button>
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

        {/* Navigation Tabs */}
        <nav className="grid grid-cols-5 gap-1.5 rounded-2xl border border-stone-200 bg-white p-1.5 shadow-2xs">
          {[
            { id: 'overview' as const, label: t.waiter.overview, icon: LayoutGrid },
            {
              id: 'orders' as const,
              label: `${t.waiter.orders} (${readyOrders.length})`,
              icon: ClipboardList,
            },
            { id: 'requests' as const, label: t.orderRequests, icon: FileEdit },
            { id: 'take_order' as const, label: t.waiter.takeOrder, icon: ShoppingBag },
            { id: 'tables' as const, label: t.waiter.tables, icon: Table2 },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                data-testid={`waiter-tab-${tab.id}`}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl px-2 py-2 text-[11px] font-semibold transition sm:flex-row sm:text-xs ${
                  active
                    ? 'bg-[#1C1917] text-amber-100'
                    : 'text-stone-600 hover:bg-stone-100'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {dataLoading && !metrics ? (
          <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-stone-500">
            Loading waiter workspace...
          </div>
        ) : (
          <>
            {activeTab === 'overview' && metrics && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {[
                    { label: t.waiter.readyOrders, value: metrics.readyOrdersCount, cls: 'border-emerald-300 bg-emerald-50 text-emerald-900' },
                    { label: t.waiter.activeOrders, value: metrics.activeOrdersCount, cls: 'border-amber-200 bg-white text-stone-900' },
                    { label: t.waiter.recentlyServed, value: metrics.recentlyServedCount, cls: 'border-stone-200 bg-white text-stone-900' },
                    { label: t.waiter.activeTables, value: metrics.activeTablesCount, cls: 'border-stone-200 bg-white text-stone-900' },
                    { label: t.waiter.availableTables, value: metrics.availableTablesCount, cls: 'border-stone-200 bg-white text-emerald-800' },
                    { label: t.waiter.occupiedTables, value: metrics.occupiedTablesCount, cls: 'border-stone-200 bg-white text-amber-800' },
                  ].map((c) => (
                    <div key={c.label} className={`rounded-2xl border p-4 shadow-2xs ${c.cls}`}>
                      <p className="text-[11px] font-semibold opacity-80">{c.label}</p>
                      <p className="mt-1.5 text-2xl font-bold">{c.value}</p>
                    </div>
                  ))}
                </div>

                {readyOrders.length > 0 && (
                  <div className="space-y-2.5">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                      {t.waiter.readyToServe}
                    </h2>
                    {readyOrders.map((order) => (
                      <div
                        key={order.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-emerald-400 bg-white p-4 shadow-sm"
                      >
                        <div>
                          <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
                            Table {order.tableNumber}
                          </span>
                          <p className="mt-1 text-sm font-bold text-stone-900">
                            {order.orderNumber} · {order.customerName}
                          </p>
                          <p className="text-xs text-stone-600">
                            {order.items.map((i) => `${i.quantity}× ${i.itemNameEn}`).join(', ')}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleMarkServed(order)}
                          data-testid={`serve-order-btn-${order.orderNumber}`}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-800"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          {t.waiter.markServed}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'orders' && (
              <div className="space-y-4">
                {readyOrders.length > 0 && (
                  <div className="space-y-2.5">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-emerald-800">
                      {t.waiter.readyToServe} ({readyOrders.length})
                    </h2>
                    {readyOrders.map((order) => (
                      <div
                        key={order.id}
                        className="rounded-2xl border-2 border-emerald-400 bg-white p-4 shadow-sm space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-900">
                              Table {order.tableNumber}
                            </span>
                            <p className="mt-1 text-sm font-bold text-stone-900">
                              {order.orderNumber} · {order.customerName}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleMarkServed(order)}
                            data-testid={`serve-order-${order.orderNumber}`}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-4 py-2.5 text-xs font-bold text-white"
                          >
                            <CheckCircle2 className="h-4 w-4" />
                            {t.waiter.markServed}
                          </button>
                        </div>
                        <div className="text-xs text-stone-600">
                          {order.items.map((it) => `${it.quantity}× ${it.itemNameEn}`).join(' · ')}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2.5">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-stone-600">
                    {t.waiter.activeOrders} ({activeOrders.length})
                  </h2>
                  {activeOrders.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-6 text-center text-xs text-stone-500">
                      No active orders right now.
                    </div>
                  ) : (
                    activeOrders.map((order) => (
                      <div
                        key={order.id}
                        className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-stone-900">
                            Table {order.tableNumber} · {order.orderNumber}
                          </span>
                          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-900">
                            {t.orderStatus[order.status]}
                          </span>
                        </div>
                        <p className="text-xs text-stone-500">
                          {order.customerName} · {order.assignedChefName ? `Chef: ${order.assignedChefName}` : 'Waiting for chef'}
                        </p>
                      </div>
                    ))
                  )}
                </div>

                {rejectedOrders.length > 0 && (
                  <div className="space-y-2">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-rose-700">
                      Rejected by Kitchen ({rejectedOrders.length})
                    </h2>
                    {rejectedOrders.slice(0, 5).map((order) => (
                      <div
                        key={order.id}
                        className="rounded-2xl border border-rose-200 bg-rose-50/70 p-3.5 text-xs"
                      >
                        <p className="font-bold text-rose-900">
                          Table {order.tableNumber} · {order.orderNumber} ({order.customerName})
                        </p>
                        <p className="mt-1 text-rose-700">
                          Reason: {order.rejectionReason ?? 'No reason recorded'}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {servedOrders.length > 0 && (
                  <div className="space-y-2">
                    <h2 className="text-xs font-bold uppercase tracking-wider text-stone-500">
                      {t.waiter.recentlyServed}
                    </h2>
                    {servedOrders.slice(0, 8).map((order) => (
                      <div
                        key={order.id}
                        className="flex items-center justify-between rounded-2xl border border-stone-200 bg-white p-3.5 text-xs"
                      >
                        <div>
                          <p className="font-bold text-stone-900">
                            Table {order.tableNumber} · {order.orderNumber}
                          </p>
                          <p className="text-stone-500">
                            {order.servedByStaffName
                              ? `${t.waiter.servedBy}: ${order.servedByStaffName}`
                              : order.customerName}
                          </p>
                        </div>
                        <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700">
                          {t.orderStatus[order.status]}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'take_order' && menu && (
              <form onSubmit={handleSubmitProxyOrder} className="space-y-4">
                <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-3">
                  <h2 className="text-sm font-bold text-stone-900">Customer &amp; Table</h2>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <select
                      required
                      value={selectedTableId}
                      onChange={(e) => setSelectedTableId(e.target.value)}
                      data-testid="waiter-table-select"
                      className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                    >
                      <option value="">{t.waiter.selectTable}</option>
                      {tables
                        .filter((tb) => tb.status !== 'MERGED')
                        .map((tb) => (
                          <option key={tb.id} value={tb.id}>
                            Table {tb.tableNumber} ({tb.status})
                          </option>
                        ))}
                    </select>
                    <input
                      type="text"
                      required
                      placeholder="Customer Name"
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      data-testid="waiter-customer-name"
                      className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
                    />
                    <input
                      type="tel"
                      required
                      placeholder="Phone Number"
                      value={guestPhone}
                      onChange={(e) => setGuestPhone(e.target.value)}
                      data-testid="waiter-customer-phone"
                      className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
                  <input
                    type="text"
                    value={menuSearch}
                    onChange={(e) => setMenuSearch(e.target.value)}
                    placeholder={t.customer.searchPlaceholder}
                    className="w-full rounded-2xl border border-stone-200 bg-white py-2.5 pl-10 pr-4 text-sm"
                  />
                </div>

                <div className="grid gap-2.5 sm:grid-cols-2">
                  {filteredMenuItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 rounded-2xl border border-stone-200 bg-white p-3"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-stone-100 text-stone-400">
                          {item.imageUrl ? (
                            <img src={item.imageUrl} alt={item.nameEn} className="h-full w-full object-cover" />
                          ) : (
                            <Utensils className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-bold text-stone-900">{item.nameEn}</p>
                          <p className="text-xs font-semibold text-amber-800">
                            Rs. {item.basePrice.toFixed(0)}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={!item.isAvailable}
                        onClick={() => setCustomizingItem(item)}
                        data-testid={`waiter-add-item-${item.id}`}
                        className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-semibold text-amber-100 disabled:bg-stone-200 disabled:text-stone-400"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {item.isAvailable ? 'Add' : 'Out'}
                      </button>
                    </div>
                  ))}
                </div>

                {cart.length > 0 && cartTotals && (
                  <div className="rounded-2xl border border-amber-300 bg-white p-4 shadow-sm space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                      Order Summary ({cart.reduce((s, c) => s + c.quantity, 0)} items)
                    </h3>
                    <div className="space-y-1.5 text-xs">
                      {cart.map((c) => (
                        <div key={c.cartLineId} className="flex items-center justify-between">
                          <span>
                            {c.quantity}× {c.menuItem.nameEn}
                            {c.sizeName ? ` (${c.sizeName})` : ''}
                          </span>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">Rs. {getCartLineTotal(c).toFixed(2)}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((prev) => prev.filter((x) => x.cartLineId !== c.cartLineId))
                              }
                              className="text-rose-600 hover:underline"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between border-t border-stone-100 pt-2 text-sm font-bold text-stone-900">
                      <span>Total (incl. VAT/SC)</span>
                      <span>Rs. {cartTotals.totalAmount.toFixed(2)}</span>
                    </div>
                    <button
                      type="submit"
                      disabled={submittingOrder}
                      data-testid="waiter-submit-order-btn"
                      className="w-full rounded-xl bg-[#1C1917] py-3 text-sm font-semibold text-amber-100"
                    >
                      {submittingOrder ? 'Sending to Kitchen...' : 'Submit Order to Kitchen'}
                    </button>
                  </div>
                )}
              </form>
            )}

            {activeTab === 'requests' && <OrderRequestsPanel />}

            {activeTab === 'tables' && (
              <div className="space-y-4">
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowCheckout((v) => !v);
                      setCheckoutTableId(tables[0]?.id ?? '');
                      setCheckoutOrderIds([]);
                    }}
                    data-testid="waiter-open-checkout-btn"
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-2 text-xs font-semibold text-amber-100"
                  >
                    <ClipboardList className="h-4 w-4 text-amber-300" />
                    {t.waiter.requestCheckout}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowMergeRequest((v) => !v);
                      setMergeParentId(tables[0]?.id ?? '');
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700"
                  >
                    <GitMerge className="h-4 w-4 text-purple-700" />
                    {t.waiter.requestMerge}
                  </button>
                </div>

                {showCheckout && (
                  <form
                    onSubmit={handleSubmitCheckoutRequest}
                    className="rounded-2xl border border-amber-300 bg-amber-50/50 p-4 space-y-3"
                    data-testid="waiter-checkout-form"
                  >
                    <h3 className="text-xs font-bold text-stone-900">{t.waiter.requestCheckout}</h3>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <select
                        value={checkoutTableId}
                        onChange={(e) => {
                          setCheckoutTableId(e.target.value);
                          setCheckoutOrderIds([]);
                        }}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                      >
                        {tables.map((tb) => (
                          <option key={tb.id} value={tb.id}>
                            Table {tb.tableNumber}
                          </option>
                        ))}
                      </select>
                      <select
                        value={checkoutBillType}
                        onChange={(e) =>
                          setCheckoutBillType(e.target.value as 'INDIVIDUAL' | 'COMBINED_TABLE')
                        }
                        className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                      >
                        <option value="INDIVIDUAL">{t.waiter.individualBill}</option>
                        <option value="COMBINED_TABLE">{t.waiter.combinedTableBill}</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      {orders
                        .filter(
                          (o) =>
                            o.tableId === checkoutTableId &&
                            o.status !== 'REJECTED' &&
                            o.status !== 'CANCELLED'
                        )
                        .map((ord) => {
                          const checked = checkoutOrderIds.includes(ord.id);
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
                                    setCheckoutOrderIds((prev) =>
                                      checkoutBillType === 'INDIVIDUAL'
                                        ? checked
                                          ? []
                                          : [ord.id]
                                        : checked
                                          ? prev.filter((id) => id !== ord.id)
                                          : [...prev, ord.id]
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

                    <input
                      type="text"
                      value={checkoutNote}
                      onChange={(e) => setCheckoutNote(e.target.value)}
                      placeholder="Optional note for cashier/owner..."
                      className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCheckout(false)}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold"
                      >
                        {t.cancel}
                      </button>
                      <button
                        type="submit"
                        disabled={checkoutOrderIds.length === 0}
                        className="rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-semibold text-amber-100 disabled:opacity-40"
                      >
                        {t.waiter.requestCheckout}
                      </button>
                    </div>
                  </form>
                )}

                {showMergeRequest && (
                  <form
                    onSubmit={handleSubmitMergeRequest}
                    className="rounded-2xl border border-purple-200 bg-purple-50/40 p-4 space-y-3"
                  >
                    <h3 className="text-xs font-bold text-stone-900">{t.waiter.requestMerge}</h3>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <select
                        value={mergeType}
                        onChange={(e) => setMergeType(e.target.value as 'MERGE' | 'SEPARATE')}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                      >
                        <option value="MERGE">Request Merge</option>
                        <option value="SEPARATE">Request Separation</option>
                      </select>
                      <select
                        value={mergeParentId}
                        onChange={(e) => setMergeParentId(e.target.value)}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                      >
                        {tables.map((tb) => (
                          <option key={tb.id} value={tb.id}>
                            Table {tb.tableNumber}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      type="text"
                      value={mergeNote}
                      onChange={(e) => setMergeNote(e.target.value)}
                      placeholder="Specify tables / guest group note..."
                      className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowMergeRequest(false)}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold"
                      >
                        {t.cancel}
                      </button>
                      <button
                        type="submit"
                        className="rounded-xl bg-purple-700 px-4 py-1.5 text-xs font-semibold text-white"
                      >
                        Send Request
                      </button>
                    </div>
                  </form>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  {tables.map((tb) => (
                    <div
                      key={tb.id}
                      className="rounded-2xl border border-stone-200 bg-white p-4 shadow-2xs space-y-3"
                    >
                      <div className="flex items-start justify-between">
                        <div>
                          <p className="font-display text-xl font-bold text-stone-900">
                            Table {tb.tableNumber}
                          </p>
                          <p className="text-xs text-stone-500">
                            {tb.label || 'Main'} · {tb.activeOrderCount} active orders
                          </p>
                          {tb.assignedWaiterName && (
                            <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                              <UserCheck className="h-3 w-3" /> {tb.assignedWaiterName}
                            </p>
                          )}
                          {tb.upcomingReservation && !tb.upcomingReservation.checkedInAt && (
                            <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-900">
                              Reserved: {tb.upcomingReservation.customerName} ({tb.upcomingReservation.reservationDate}{' '}
                              {tb.upcomingReservation.reservationTime} · {tb.upcomingReservation.guestCount} guests)
                            </p>
                          )}
                        </div>
                        <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-[11px] font-bold text-stone-800">
                          {t.tableStatus[tb.status]}
                        </span>
                      </div>

                      {tb.status !== 'MERGED' && (
                        <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-2.5">
                          {tb.upcomingReservation && !tb.upcomingReservation.checkedInAt && (
                            <button
                              type="button"
                              onClick={() =>
                                handleReservationCheckIn(tb.upcomingReservation!.id, tb.tableNumber)
                              }
                              data-testid={`waiter-checkin-${tb.tableNumber}`}
                              className="rounded-xl bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white"
                            >
                              Check In Guest
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              handleTableOccupancy(
                                tb.id,
                                tb.status === 'AVAILABLE' ? 'OCCUPIED' : 'AVAILABLE'
                              )
                            }
                            className="rounded-xl border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs font-semibold text-stone-700"
                          >
                            Mark {tb.status === 'AVAILABLE' ? 'Occupied' : 'Available'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAssignTableToMe(tb.id)}
                            className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900"
                          >
                            {t.waiter.assignToMe}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {customizingItem && (
        <CustomizeDishModal
          item={customizingItem}
          onClose={() => setCustomizingItem(null)}
          onAdd={(ci) => {
            setCart((prev) => [...prev, ci]);
            mutationIdRef.current = null;
          }}
        />
      )}
    </div>
  );
}
