import { useCallback, useEffect, useRef, useState } from 'react';
import { io as createSocket } from 'socket.io-client';
import {
  canChefModifyOrder,
  type NotificationRecord,
  type OrderStatus,
  type PublicStaffProfile,
  type StaffOrder,
} from '@rms/shared';
import {
  AlertTriangle,
  Bell,
  ChefHat,
  Clock,
  Flame,
  UserCheck,
  Volume2,
  VolumeX,
  X,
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
import { OrderRequestsPanel } from '../components/staff/OrderRequestsPanel';

const KANBAN_COLUMNS: Array<{ key: 'NEW' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'COMPLETED'; statuses: OrderStatus[] }> = [
  { key: 'NEW', statuses: ['NEW'] },
  { key: 'ACCEPTED', statuses: ['ACCEPTED'] },
  { key: 'PREPARING', statuses: ['PREPARING'] },
  { key: 'READY', statuses: ['READY'] },
  { key: 'COMPLETED', statuses: ['SERVED', 'COMPLETED'] },
];

function formatWaitingDuration(createdAtIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(createdAtIso).getTime()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ${mins % 60}m`;
  }
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

export function KitchenPortalPage() {
  const { session, loading, selectActiveChef } = useAuth();
  const { t } = useI18n();
  const { isOnline, outboxItems, enqueueMutation, reportOfflineError } = useNetwork();

  const [chefs, setChefs] = useState<PublicStaffProfile[]>([]);
  const [orders, setOrders] = useState<StaffOrder[]>([]);
  const [boardLoading, setBoardLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [pinPromptChef, setPinPromptChef] = useState<PublicStaffProfile | null>(null);
  const [chefPin, setChefPin] = useState('');

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    return localStorage.getItem('rms_kitchen_sound') !== '0';
  });
  const [highlightedOrderIds, setHighlightedOrderIds] = useState<Set<string>>(new Set());
  const [newOrderBanner, setNewOrderBanner] = useState<string | null>(null);
  const [rejectingOrder, setRejectingOrder] = useState<StaffOrder | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [kitchenView, setKitchenView] = useState<'board' | 'requests'>('board');

  const seenNewOrderIdsRef = useRef<Set<string>>(new Set());
  const initialLoadedRef = useRef(false);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const authorized =
    session &&
    (session.staff.role === 'CHEF' ||
      session.staff.role === 'OWNER' ||
      session.staff.role === 'ADMIN');

  const actingChefId =
    session?.activeChef?.id ?? (session?.staff.role === 'CHEF' ? session.staff.id : null);

  const loadBoardData = useCallback(async () => {
    setBoardLoading(true);
    try {
      const [chefsRes, ordersRes] = await Promise.all([
        apiRequest<{ chefs: PublicStaffProfile[] }>('/api/auth/kitchen/chefs'),
        apiRequest<{ orders: StaffOrder[] }>('/api/kitchen/orders'),
      ]);
      setChefs(chefsRes.chefs);
      setOrders(ordersRes.orders);
      await setMetaValue('kitchen_chefs', chefsRes.chefs).catch(() => undefined);
      if (ordersRes.orders.length > 0) {
        await offlineDb.staffOrders.bulkPut(ordersRes.orders).catch(() => undefined);
      }
      if (!initialLoadedRef.current) {
        for (const o of ordersRes.orders) {
          seenNewOrderIdsRef.current.add(o.id);
        }
        initialLoadedRef.current = true;
      }
    } catch (err) {
      if (isNetworkConnectivityError(err) || !navigator.onLine) {
        reportOfflineError();
        const [cachedChefs, cachedOrders] = await Promise.all([
          getMetaValue<PublicStaffProfile[]>('kitchen_chefs'),
          offlineDb.staffOrders.toArray().catch(() => [] as StaffOrder[]),
        ]);
        if (cachedChefs) setChefs(cachedChefs);
        if (cachedOrders.length > 0) setOrders(cachedOrders);
      } else {
        setActionError(err instanceof ApiError ? err.message : 'Failed to load kitchen orders');
      }
    } finally {
      setBoardLoading(false);
    }
  }, [reportOfflineError]);

  useEffect(() => {
    if (!authorized) return;
    loadBoardData();

    const timer = setInterval(() => setNowMs(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [authorized, loadBoardData]);

  useEffect(() => {
    if (!authorized) return;

    const socket = createSocket({ withCredentials: true });

    socket.on('order:created', (incoming: StaffOrder) => {
      setOrders((prev) => {
        if (prev.some((o) => o.id === incoming.id)) return prev;
        return [incoming, ...prev];
      });

      if (!seenNewOrderIdsRef.current.has(incoming.id)) {
        seenNewOrderIdsRef.current.add(incoming.id);
        setHighlightedOrderIds((prev) => new Set(prev).add(incoming.id));
        setNewOrderBanner(`${t.kitchen.newOrderBanner} (${incoming.orderNumber} · Table ${incoming.tableNumber})`);
        if (soundEnabledRef.current) {
          playAlertChime('new_order');
        }
      }
    });

    socket.on('order:updated', (incoming: StaffOrder) => {
      setOrders((prev) => {
        const idx = prev.findIndex((o) => o.id === incoming.id);
        if (idx === -1) return [incoming, ...prev];
        const next = [...prev];
        next[idx] = incoming;
        return next;
      });
      if (incoming.status !== 'NEW') {
        setHighlightedOrderIds((prev) => {
          if (!prev.has(incoming.id)) return prev;
          const next = new Set(prev);
          next.delete(incoming.id);
          return next;
        });
      }
    });

    socket.on('connect', () => {
      loadBoardData();
    });

    function onSyncApplied() {
      void loadBoardData();
    }
    window.addEventListener('rms:sync-applied', onSyncApplied);

    return () => {
      window.removeEventListener('rms:sync-applied', onSyncApplied);
      socket.disconnect();
    };
  }, [authorized, loadBoardData, t.kitchen.newOrderBanner]);

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    localStorage.setItem('rms_kitchen_sound', next ? '1' : '0');
  }

  async function handleSelectChef(chef: PublicStaffProfile) {
    setSwitchError(null);
    if (
      session?.staff.role === 'OWNER' ||
      session?.staff.role === 'ADMIN' ||
      session?.staff.id === chef.id
    ) {
      try {
        await selectActiveChef(chef.id);
      } catch (err) {
        setSwitchError(err instanceof ApiError ? err.message : 'Failed to switch chef');
      }
      return;
    }
    setPinPromptChef(chef);
    setChefPin('');
  }

  async function confirmChefPin(e: React.FormEvent) {
    e.preventDefault();
    if (!pinPromptChef) return;
    setSwitchError(null);
    try {
      await selectActiveChef(pinPromptChef.id, chefPin);
      setPinPromptChef(null);
      setChefPin('');
    } catch (err) {
      setSwitchError(err instanceof ApiError ? err.message : 'Invalid chef PIN');
    }
  }

  function replaceOrderInState(updated: StaffOrder) {
    setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    void offlineDb.staffOrders.put(updated).catch(() => undefined);
  }

  async function handleClaim(order: StaffOrder) {
    setActionError(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'order',
        entityId: order.id,
        operation: 'KITCHEN_CLAIM',
        payload: { expectedVersion: order.version, localTimestamp: new Date().toISOString() },
        actorType: 'STAFF',
        actorId: actingChefId ?? session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
        expectedVersion: order.version,
      });
      return;
    }
    try {
      const res = await apiRequest<{ order: StaffOrder }>(
        `/api/kitchen/orders/${order.id}/claim`,
        {
          method: 'POST',
          body: JSON.stringify({ clientMutationId: mutationId, expectedVersion: order.version }),
        }
      );
      replaceOrderInState(res.order);
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'order',
          entityId: order.id,
          operation: 'KITCHEN_CLAIM',
          payload: { expectedVersion: order.version, localTimestamp: new Date().toISOString() },
          actorType: 'STAFF',
          actorId: actingChefId ?? session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          expectedVersion: order.version,
        });
        return;
      }
      setActionError(err instanceof ApiError ? err.message : 'Unable to claim order');
    }
  }

  async function handleTransition(
    order: StaffOrder,
    nextStatus: 'ACCEPTED' | 'PREPARING' | 'READY' | 'COMPLETED'
  ) {
    setActionError(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'order',
        entityId: order.id,
        operation: 'KITCHEN_TRANSITION',
        payload: { nextStatus, expectedVersion: order.version, localTimestamp: new Date().toISOString() },
        actorType: 'STAFF',
        actorId: actingChefId ?? session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
        expectedVersion: order.version,
      });
      return;
    }
    try {
      const res = await apiRequest<{ order: StaffOrder }>(
        `/api/kitchen/orders/${order.id}/transition`,
        {
          method: 'POST',
          body: JSON.stringify({
            nextStatus,
            expectedVersion: order.version,
            clientMutationId: mutationId,
          }),
        }
      );
      replaceOrderInState(res.order);
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'order',
          entityId: order.id,
          operation: 'KITCHEN_TRANSITION',
          payload: { nextStatus, expectedVersion: order.version, localTimestamp: new Date().toISOString() },
          actorType: 'STAFF',
          actorId: actingChefId ?? session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          expectedVersion: order.version,
        });
        return;
      }
      setActionError(err instanceof ApiError ? err.message : 'Unable to update order stage');
    }
  }

  async function handleRejectSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!rejectingOrder) return;
    setActionError(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'order',
        entityId: rejectingOrder.id,
        operation: 'KITCHEN_REJECT',
        payload: {
          reason: rejectionReason.trim(),
          expectedVersion: rejectingOrder.version,
          localTimestamp: new Date().toISOString(),
        },
        actorType: 'STAFF',
        actorId: actingChefId ?? session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
        expectedVersion: rejectingOrder.version,
      });
      setRejectingOrder(null);
      setRejectionReason('');
      return;
    }
    try {
      const res = await apiRequest<{ order: StaffOrder }>(
        `/api/kitchen/orders/${rejectingOrder.id}/reject`,
        {
          method: 'POST',
          body: JSON.stringify({
            reason: rejectionReason.trim(),
            expectedVersion: rejectingOrder.version,
            clientMutationId: mutationId,
          }),
        }
      );
      replaceOrderInState(res.order);
      setRejectingOrder(null);
      setRejectionReason('');
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'order',
          entityId: rejectingOrder.id,
          operation: 'KITCHEN_REJECT',
          payload: {
            reason: rejectionReason.trim(),
            expectedVersion: rejectingOrder.version,
            localTimestamp: new Date().toISOString(),
          },
          actorType: 'STAFF',
          actorId: actingChefId ?? session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          expectedVersion: rejectingOrder.version,
        });
        setRejectingOrder(null);
        setRejectionReason('');
        return;
      }
      setActionError(err instanceof ApiError ? err.message : 'Unable to reject order');
    }
  }

  async function handlePriorityChange(order: StaffOrder, priorityRank: number) {
    setActionError(null);
    const mutationId = crypto.randomUUID();
    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'order',
        entityId: order.id,
        operation: 'KITCHEN_PRIORITY',
        payload: { priorityRank, expectedVersion: order.version },
        actorType: 'STAFF',
        actorId: actingChefId ?? session?.staff.id ?? null,
        actorRole: session?.staff.role ?? null,
        expectedVersion: order.version,
      });
      return;
    }
    try {
      const res = await apiRequest<{ order: StaffOrder }>(
        `/api/kitchen/orders/${order.id}/priority`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            priorityRank,
            expectedVersion: order.version,
            clientMutationId: mutationId,
          }),
        }
      );
      replaceOrderInState(res.order);
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'order',
          entityId: order.id,
          operation: 'KITCHEN_PRIORITY',
          payload: { priorityRank, expectedVersion: order.version },
          actorType: 'STAFF',
          actorId: actingChefId ?? session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          expectedVersion: order.version,
        });
        return;
      }
      setActionError(err instanceof ApiError ? err.message : 'Unable to change priority');
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle={t.kitchenPortal} />
        <div className="p-8 text-center text-sm text-stone-500">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2]">
      <TopBar
        portalTitle={t.kitchenPortal}
        onNavigateNotification={(n: NotificationRecord) => {
          if (n.entityType === 'order_request') setKitchenView('requests');
          else setKitchenView('board');
        }}
      />
      <main className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6">
        {!authorized ? (
          <StaffLoginCard
            portal="KITCHEN"
            title={t.kitchenPortal}
            subtitle="Shared Kitchen Terminal / Chef PIN Sign-In"
          />
        ) : (
          <div className="space-y-4">
            {/* Kitchen Header Bar: Active Chef Switcher + Sound Control */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-stone-900 text-amber-300">
                  <ChefHat className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    {t.activeChef}
                  </p>
                  <p className="text-sm font-bold text-stone-900" data-testid="active-chef-name">
                    {session.activeChef?.fullName ??
                      (session.staff.role === 'CHEF'
                        ? session.staff.fullName
                        : 'Oversight Mode (Select Chef to Claim)')}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {chefs.map((chef) => {
                  const isActive = actingChefId === chef.id;
                  return (
                    <button
                      key={chef.id}
                      type="button"
                      onClick={() => handleSelectChef(chef)}
                      data-testid={`select-chef-${chef.username}`}
                      className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        isActive
                          ? 'border-amber-600 bg-amber-50 text-amber-950'
                          : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                      }`}
                    >
                      {chef.fullName}
                    </button>
                  );
                })}

                <div className="mx-1 hidden h-6 w-px bg-stone-200 sm:block" />

                <button
                  type="button"
                  onClick={toggleSound}
                  data-testid="kitchen-sound-toggle"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    soundEnabled
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-stone-200 bg-stone-100 text-stone-600'
                  }`}
                >
                  {soundEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                  {soundEnabled ? t.kitchen.soundOn : t.kitchen.soundMuted}
                </button>
                <button
                  type="button"
                  onClick={() => playAlertChime('new_order')}
                  className="rounded-xl border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-50"
                >
                  {t.kitchen.testSound}
                </button>

                <div className="flex rounded-xl border border-stone-200 bg-stone-50 p-1">
                  <button
                    type="button"
                    onClick={() => setKitchenView('board')}
                    data-testid="kitchen-view-board"
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      kitchenView === 'board' ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600'
                    }`}
                  >
                    Board
                  </button>
                  <button
                    type="button"
                    onClick={() => setKitchenView('requests')}
                    data-testid="kitchen-view-requests"
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      kitchenView === 'requests' ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600'
                    }`}
                  >
                    {t.orderRequests}
                  </button>
                </div>
              </div>
            </div>

            {!isOnline && (
              <div
                data-testid="kitchen-offline-banner"
                className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-semibold text-amber-950"
              >
                {t.offlineSync.otherDeviceWarning}
              </div>
            )}

            {newOrderBanner && (
              <div
                className="flex items-center justify-between gap-3 rounded-2xl border border-amber-400 bg-amber-50 px-4 py-3 text-xs font-bold text-amber-950 shadow-sm"
                data-testid="kitchen-new-order-alert"
              >
                <span className="inline-flex items-center gap-2">
                  <Bell className="h-4 w-4 text-amber-700" />
                  {newOrderBanner}
                </span>
                <button
                  type="button"
                  onClick={() => setNewOrderBanner(null)}
                  className="rounded-lg p-1 hover:bg-amber-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {(switchError || actionError) && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
                {switchError || actionError}
              </div>
            )}

            {pinPromptChef && (
              <form
                onSubmit={confirmChefPin}
                className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-300 bg-amber-50/70 p-4"
              >
                <span className="text-xs font-semibold text-stone-800">
                  Enter PIN for {pinPromptChef.fullName}:
                </span>
                <input
                  type="password"
                  inputMode="numeric"
                  value={chefPin}
                  onChange={(e) => setChefPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-sm"
                  placeholder="PIN"
                  data-testid="chef-switch-pin-input"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-stone-900 px-3 py-1.5 text-xs font-semibold text-amber-100"
                  data-testid="chef-switch-pin-confirm"
                >
                  {t.confirm}
                </button>
                <button
                  type="button"
                  onClick={() => setPinPromptChef(null)}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-600"
                >
                  {t.cancel}
                </button>
              </form>
            )}

            {rejectingOrder && (
              <form
                onSubmit={handleRejectSubmit}
                className="rounded-2xl border border-rose-300 bg-rose-50/80 p-4 space-y-3"
                data-testid="reject-order-form"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-rose-900">
                    Reject Order {rejectingOrder.orderNumber} (Table {rejectingOrder.tableNumber})
                  </span>
                  <button type="button" onClick={() => setRejectingOrder(null)}>
                    <X className="h-4 w-4 text-rose-700" />
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    placeholder={t.kitchen.rejectionReasonPlaceholder}
                    className="flex-1 rounded-xl border border-rose-300 bg-white px-3 py-2 text-xs"
                    data-testid="rejection-reason-input"
                  />
                  <button
                    type="submit"
                    className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white"
                    data-testid="confirm-reject-btn"
                  >
                    {t.kitchen.reject}
                  </button>
                </div>
              </form>
            )}

            {kitchenView === 'requests' ? (
              <OrderRequestsPanel />
            ) : boardLoading && orders.length === 0 ? (
              <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-stone-500">
                Loading kitchen board...
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                {KANBAN_COLUMNS.map((col) => {
                  const colOrders = orders
                    .filter((o) => col.statuses.includes(o.status))
                    .sort((a, b) => {
                      if (b.priorityRank !== a.priorityRank) return b.priorityRank - a.priorityRank;
                      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
                    });

                  return (
                    <section
                      key={col.key}
                      data-testid={`kanban-col-${col.key}`}
                      className="flex min-h-[420px] flex-col rounded-2xl border border-stone-200 bg-stone-50/70 p-3"
                    >
                      <div className="mb-3 flex items-center justify-between border-b border-stone-200 pb-2.5">
                        <h2 className="text-xs font-bold uppercase tracking-wider text-stone-800">
                          {t.orderStatus[col.key]}
                        </h2>
                        <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-stone-700 shadow-2xs">
                          {colOrders.length}
                        </span>
                      </div>

                      <div className="flex-1 space-y-3">
                        {colOrders.length === 0 ? (
                          <p className="py-10 text-center text-xs text-stone-400">
                            {t.kitchen.noOrdersInStage}
                          </p>
                        ) : (
                          colOrders.map((order) => {
                            const canModify = canChefModifyOrder(
                              session.staff.role,
                              actingChefId,
                              order.assignedChefId
                            );
                            const isNewHighlight = highlightedOrderIds.has(order.id);
                            const isTerminal =
                              order.status === 'COMPLETED' || order.status === 'SERVED';

                            return (
                              <article
                                key={order.id}
                                data-testid={`kitchen-card-${order.orderNumber}`}
                                className={`rounded-2xl border bg-white p-3.5 shadow-xs space-y-3 transition ${
                                  isNewHighlight
                                    ? 'border-amber-500 ring-2 ring-amber-300/70'
                                    : order.priorityRank >= 2
                                      ? 'border-rose-300'
                                      : 'border-stone-200'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="rounded-lg bg-[#1C1917] px-2 py-0.5 text-xs font-bold text-amber-200">
                                        Table {order.tableNumber}
                                      </span>
                                      {order.priorityRank >= 2 && (
                                        <span className="rounded-lg bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                                          RUSH
                                        </span>
                                      )}
                                      {order.priorityRank === 1 && (
                                        <span className="rounded-lg bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                          HIGH
                                        </span>
                                      )}
                                      {order.status === 'SERVED' && (
                                        <span className="rounded-lg bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                          Served
                                        </span>
                                      )}
                                      {outboxItems.some(
                                        (q) =>
                                          q.entityId === order.id &&
                                          (q.status === 'QUEUED' || q.status === 'SYNCING' || q.status === 'CONFLICT')
                                      ) && (
                                        <span
                                          data-testid={`kitchen-pending-sync-${order.orderNumber}`}
                                          className="rounded-lg bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900"
                                        >
                                          {t.offlineSync.queuedBadge}
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-1 text-xs font-bold text-stone-900">
                                      {order.orderNumber}
                                    </p>
                                    <p className="text-[11px] text-stone-500">
                                      {order.customerName} · {new Date(order.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                    </p>
                                  </div>
                                  <div className="text-right">
                                    <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700">
                                      <Clock className="h-3 w-3 text-amber-700" />
                                      {formatWaitingDuration(order.createdAt, nowMs)}
                                    </span>
                                    <p className="mt-1 text-xs font-bold text-stone-900">
                                      Rs. {order.totalAmount.toFixed(2)}
                                    </p>
                                  </div>
                                </div>

                                {/* Items & Customizations */}
                                <div className="space-y-2 border-y border-stone-100 py-2.5 text-xs">
                                  {order.items.map((it) => (
                                    <div key={it.id} className="space-y-1">
                                      <div className="flex justify-between gap-2 font-semibold text-stone-900">
                                        <span>
                                          {it.quantity}× {it.itemNameEn}
                                          {it.sizeName ? ` (${it.sizeName})` : ''}
                                        </span>
                                        {it.spiceLevel && (
                                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-rose-700">
                                            <Flame className="h-3 w-3" />
                                            {it.spiceLevel}
                                          </span>
                                        )}
                                      </div>
                                      {it.addons.length > 0 && (
                                        <p className="text-[11px] text-stone-600">
                                          + {it.addons.map((a) => a.nameEn).join(', ')}
                                        </p>
                                      )}
                                      {it.specialInstructions && (
                                        <div className="flex items-start gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold text-amber-950">
                                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-700" />
                                          <span>
                                            {t.kitchen.specialNote}: {it.specialInstructions}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                  ))}
                                </div>

                                {/* Chef Assignment & Priority */}
                                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                  <span className="inline-flex items-center gap-1 font-medium text-stone-600">
                                    <UserCheck className="h-3.5 w-3.5 text-amber-700" />
                                    {order.assignedChefName ?? t.kitchen.unassigned}
                                  </span>

                                  {!isTerminal && canModify && (
                                    <select
                                      aria-label="Order Priority"
                                      value={order.priorityRank >= 2 ? 2 : order.priorityRank === 1 ? 1 : 0}
                                      onChange={(e) =>
                                        handlePriorityChange(order, Number(e.target.value))
                                      }
                                      className="rounded-lg border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-semibold text-stone-700"
                                    >
                                      <option value={0}>{t.kitchen.priorityNormal}</option>
                                      <option value={1}>{t.kitchen.priorityHigh}</option>
                                      <option value={2}>{t.kitchen.priorityUrgent}</option>
                                    </select>
                                  )}
                                </div>

                                {/* Manual Stage Actions */}
                                <div className="flex flex-wrap gap-2 pt-1">
                                  {!order.assignedChefId && actingChefId && !isTerminal && (
                                    <button
                                      type="button"
                                      onClick={() => handleClaim(order)}
                                      data-testid={`claim-order-${order.orderNumber}`}
                                      className="rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                                    >
                                      {t.kitchen.claimOrder}
                                    </button>
                                  )}

                                  {canModify ? (
                                    <>
                                      {order.status === 'NEW' && (
                                        <button
                                          type="button"
                                          onClick={() => handleTransition(order, 'ACCEPTED')}
                                          data-testid={`accept-order-${order.orderNumber}`}
                                          className="flex-1 rounded-xl bg-[#1C1917] px-3 py-2 text-xs font-semibold text-amber-100 hover:bg-stone-800"
                                        >
                                          {t.kitchen.accept}
                                        </button>
                                      )}
                                      {order.status === 'ACCEPTED' && (
                                        <button
                                          type="button"
                                          onClick={() => handleTransition(order, 'PREPARING')}
                                          data-testid={`prepare-order-${order.orderNumber}`}
                                          className="flex-1 rounded-xl bg-amber-700 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-800"
                                        >
                                          {t.kitchen.startPreparing}
                                        </button>
                                      )}
                                      {order.status === 'PREPARING' && (
                                        <button
                                          type="button"
                                          onClick={() => handleTransition(order, 'READY')}
                                          data-testid={`ready-order-${order.orderNumber}`}
                                          className="flex-1 rounded-xl bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                                        >
                                          {t.kitchen.markReady}
                                        </button>
                                      )}
                                      {(order.status === 'READY' || order.status === 'SERVED') && (
                                        <button
                                          type="button"
                                          onClick={() => handleTransition(order, 'COMPLETED')}
                                          data-testid={`complete-order-${order.orderNumber}`}
                                          className="flex-1 rounded-xl bg-stone-800 px-3 py-2 text-xs font-semibold text-white hover:bg-stone-900"
                                        >
                                          {t.kitchen.markCompleted}
                                        </button>
                                      )}
                                      {(order.status === 'NEW' ||
                                        order.status === 'ACCEPTED' ||
                                        order.status === 'PREPARING') && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setRejectingOrder(order);
                                            setRejectionReason('');
                                          }}
                                          data-testid={`reject-order-${order.orderNumber}`}
                                          className="rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                                        >
                                          {t.kitchen.reject}
                                        </button>
                                      )}
                                    </>
                                  ) : (
                                    !isTerminal && (
                                      <span className="text-[11px] italic text-stone-400">
                                        Owned by {order.assignedChefName ?? 'another chef'}
                                      </span>
                                    )
                                  )}
                                </div>
                              </article>
                            );
                          })
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
