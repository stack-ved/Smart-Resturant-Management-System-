import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { io as createSocket, type Socket } from 'socket.io-client';
import {
  roundMoney,
  type BillSummary,
  type CustomerFeedbackRecord,
  type CustomerOrder,
  type CustomerSessionProfile,
  type FoodCategory,
  type MenuItem,
  type OrderChangeRequestRecord,
  type PaymentMethodConfig,
  type ReceiptDocument,
  type ResolvedTableQr,
} from '@rms/shared';
import {
  AlertTriangle,
  ClipboardList,
  Clock,
  Plus,
  Search,
  ShoppingBag,
  UserPlus,
  Utensils,
} from 'lucide-react';
import { TopBar } from '../components/TopBar';
import { apiRequest, ApiError } from '../lib/api';
import { offlineDb } from '../lib/offlineDb';
import { isNetworkConnectivityError } from '../lib/syncEngine';
import { useI18n } from '../context/I18nContext';
import { useNetwork } from '../context/NetworkContext';
import { CustomizeDishModal } from '../components/customer/CustomizeDishModal';
import { CartDrawerModal } from '../components/customer/CartDrawerModal';
import {
  OrderTrackingPanel,
  type QueuedOfflineOrderView,
} from '../components/customer/OrderTrackingPanel';
import { CustomerPaymentModal } from '../components/customer/CustomerPaymentModal';
import { CustomerFeedbackModal } from '../components/customer/CustomerFeedbackModal';
import { OrderChangeRequestModal } from '../components/customer/OrderChangeRequestModal';
import { ReceiptModal } from '../components/billing/ReceiptModal';
import {
  getCartLineTotal,
  getCartLineUnitPrice,
  type CustomerCartItem,
} from '../components/customer/types';

interface PublicMenuResponse {
  menuVersion?: number;
  categories: FoodCategory[];
  items: MenuItem[];
  billingConfig: {
    vatPercent: number;
    serviceChargeEnabled: boolean;
    serviceChargePercent: number;
  };
}

export function CustomerTableShellPage() {
  const { qrToken } = useParams<{ qrToken: string }>();
  const { language, t } = useI18n();
  const {
    isOnline,
    outboxItems,
    enqueueMutation,
    resolveConflict,
    discardQueuedItem,
    reportOfflineError,
  } = useNetwork();

  const [resolved, setResolved] = useState<ResolvedTableQr | null>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [customerSession, setCustomerSession] = useState<CustomerSessionProfile | null>(null);
  const [menu, setMenu] = useState<PublicMenuResponse | null>(null);
  const [orders, setOrders] = useState<CustomerOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<'menu' | 'orders'>('menu');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [customizingItem, setCustomizingItem] = useState<MenuItem | null>(null);
  const [cart, setCart] = useState<CustomerCartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [orderNotice, setOrderNotice] = useState<string | null>(null);
  const [bills, setBills] = useState<BillSummary[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodConfig[]>([]);
  const [activePaymentBill, setActivePaymentBill] = useState<BillSummary | null>(null);
  const [activeReceipt, setActiveReceipt] = useState<ReceiptDocument | null>(null);
  const [submittedFeedbackOrderIds, setSubmittedFeedbackOrderIds] = useState<Set<string>>(
    () => new Set()
  );
  const [activeFeedbackOrder, setActiveFeedbackOrder] = useState<CustomerOrder | null>(null);
  const [orderRequests, setOrderRequests] = useState<OrderChangeRequestRecord[]>([]);
  const [activeChangeRequestOrder, setActiveChangeRequestOrder] = useState<CustomerOrder | null>(
    null
  );

  const pendingMutationIdRef = useRef<string | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const triggeredReadyPopupsRef = useRef<Set<string>>(new Set());
  const triggeredFeedbackPopupsRef = useRef<Set<string>>(new Set());

  const storageKey = qrToken ? `rms_cust_session_${qrToken}` : '';

  const loadCustomerOrders = useCallback(async (token: string) => {
    try {
      const [ordRes, billRes, fbRes, reqRes] = await Promise.all([
        apiRequest<{ orders: CustomerOrder[] }>('/api/public/orders', {
          headers: { 'X-Customer-Session': token },
        }),
        apiRequest<{ bills: BillSummary[] }>('/api/public/bills', {
          headers: { 'X-Customer-Session': token },
        }),
        apiRequest<{ reviews: CustomerFeedbackRecord[] }>('/api/public/feedback/my', {
          headers: { 'X-Customer-Session': token },
        }).catch(() => ({ reviews: [] as CustomerFeedbackRecord[] })),
        apiRequest<{ requests: OrderChangeRequestRecord[] }>('/api/public/orders/requests', {
          headers: { 'X-Customer-Session': token },
        }).catch(() => ({ requests: [] as OrderChangeRequestRecord[] })),
      ]);
      setOrders(ordRes.orders ?? []);
      setBills(billRes.bills ?? []);
      setSubmittedFeedbackOrderIds(new Set((fbRes.reviews ?? []).map((r) => r.orderId)));
      setOrderRequests(reqRes.requests ?? []);
      if (ordRes.orders?.length) {
        await offlineDb.customerOrders.bulkPut(ordRes.orders).catch(() => undefined);
      }
      if (reqRes.requests?.length) {
        await offlineDb.orderRequests.bulkPut(reqRes.requests).catch(() => undefined);
      }
    } catch {
      // ignore transient offline error
    }
  }, []);

  const openPaymentForOrder = useCallback(
    async (orderId: string, tokenOverride?: string) => {
      const token = tokenOverride ?? sessionToken;
      if (!token) return;
      const existing = bills.find((b) => b.orderIds.includes(orderId));
      if (existing) {
        setActivePaymentBill(existing);
        return;
      }
      try {
        const res = await apiRequest<{ bill: BillSummary }>('/api/public/bills/individual', {
          method: 'POST',
          headers: { 'X-Customer-Session': token },
          body: JSON.stringify({ orderId }),
        });
        setBills((prev) =>
          prev.some((b) => b.id === res.bill.id) ? prev : [res.bill, ...prev]
        );
        setActivePaymentBill(res.bill);
      } catch {
        // ignore if order not eligible
      }
    },
    [bills, sessionToken]
  );

  const openReceiptForBill = useCallback(
    async (billId: string) => {
      if (!sessionToken) return;
      try {
        const res = await apiRequest<{ receipt: ReceiptDocument }>(
          `/api/public/receipts/${billId}`,
          { headers: { 'X-Customer-Session': sessionToken } }
        );
        setActiveReceipt(res.receipt);
      } catch {
        // ignore
      }
    },
    [sessionToken]
  );

  const createFreshGuestSession = useCallback(
    async (tokenQr: string) => {
      const started = await apiRequest<{ sessionToken: string; session: CustomerSessionProfile }>(
        '/api/public/customer-sessions',
        {
          method: 'POST',
          body: JSON.stringify({ qrToken: tokenQr, language }),
        }
      );
      localStorage.setItem(`rms_cust_session_${tokenQr}`, started.sessionToken);
      setSessionToken(started.sessionToken);
      setCustomerSession(started.session);
      setOrders([]);
      setBills([]);
      setCart([]);
      setSubmittedFeedbackOrderIds(new Set());
      setActiveFeedbackOrder(null);
      triggeredReadyPopupsRef.current.clear();
      triggeredFeedbackPopupsRef.current.clear();
      return started.sessionToken;
    },
    [language]
  );

  useEffect(() => {
    if (!qrToken) {
      setError('Missing table QR token');
      setLoading(false);
      return;
    }

    let cancelled = false;
    async function bootstrap() {
      setLoading(true);
      setError(null);
      try {
        const [tableData, menuData, methodsData] = await Promise.all([
          apiRequest<ResolvedTableQr>(
            `/api/public/tables/resolve/${encodeURIComponent(qrToken!)}`
          ),
          apiRequest<PublicMenuResponse>('/api/public/menu'),
          apiRequest<{ methods: PaymentMethodConfig[] }>('/api/public/payment-methods'),
        ]);
        if (cancelled) return;
        setResolved(tableData);
        setMenu(menuData);
        setPaymentMethods(methodsData.methods ?? []);

        const nowIso = new Date().toISOString();
        await Promise.all([
          offlineDb.resolvedTables
            .put({ ...tableData, qrToken: qrToken!, cachedAt: nowIso })
            .catch(() => undefined),
          offlineDb.menuSnapshots
            .put({
              key: 'public',
              menuVersion: Number(menuData.menuVersion ?? 1),
              categories: menuData.categories,
              items: menuData.items,
              billingConfig: menuData.billingConfig,
              updatedAt: nowIso,
            })
            .catch(() => undefined),
        ]);

        let token = localStorage.getItem(storageKey);
        if (token) {
          try {
            const existing = await apiRequest<{ session: CustomerSessionProfile }>(
              '/api/public/customer-sessions/current',
              { headers: { 'X-Customer-Session': token } }
            );
            if (existing.session.tableId === tableData.tableId) {
              setSessionToken(token);
              setCustomerSession(existing.session);
              await offlineDb.customerSessions
                .put({
                  qrToken: qrToken!,
                  sessionId: existing.session.id,
                  tableId: existing.session.tableId,
                  tableNumber: existing.session.tableNumber,
                  effectiveTableId: existing.session.effectiveTableId,
                  effectiveTableNumber: existing.session.effectiveTableNumber,
                  customerName: existing.session.customerName,
                  customerPhone: existing.session.customerPhone,
                  language: existing.session.language,
                  createdAt: existing.session.createdAt,
                  updatedAt: nowIso,
                })
                .catch(() => undefined);
              const cachedCart = await offlineDb.customerCarts
                .get(`${qrToken!}:${existing.session.id}`)
                .catch(() => undefined);
              if (cachedCart?.items?.length) {
                setCart(cachedCart.items);
              }
              await loadCustomerOrders(token);
              return;
            }
          } catch {
            token = null;
          }
        }
        const newToken = await createFreshGuestSession(qrToken!);
        const createdSession = await apiRequest<{ session: CustomerSessionProfile }>(
          '/api/public/customer-sessions/current',
          { headers: { 'X-Customer-Session': newToken } }
        ).catch(() => null);
        if (createdSession?.session) {
          await offlineDb.customerSessions
            .put({
              qrToken: qrToken!,
              sessionId: createdSession.session.id,
              tableId: createdSession.session.tableId,
              tableNumber: createdSession.session.tableNumber,
              effectiveTableId: createdSession.session.effectiveTableId,
              effectiveTableNumber: createdSession.session.effectiveTableNumber,
              customerName: createdSession.session.customerName,
              customerPhone: createdSession.session.customerPhone,
              language: createdSession.session.language,
              createdAt: createdSession.session.createdAt,
              updatedAt: new Date().toISOString(),
            })
            .catch(() => undefined);
        }
      } catch (err) {
        if (isNetworkConnectivityError(err) || !navigator.onLine) {
          reportOfflineError();
          const [cachedTable, cachedMenu, cachedSess] = await Promise.all([
            offlineDb.resolvedTables.get(qrToken!).catch(() => undefined),
            offlineDb.menuSnapshots.get('public').catch(() => undefined),
            offlineDb.customerSessions.get(qrToken!).catch(() => undefined),
          ]);
          if (cachedTable && cachedMenu) {
            if (cancelled) return;
            setResolved(cachedTable);
            setMenu({
              menuVersion: cachedMenu.menuVersion,
              categories: cachedMenu.categories,
              items: cachedMenu.items,
              billingConfig: cachedMenu.billingConfig,
            });
            const savedToken = localStorage.getItem(storageKey);
            if (savedToken) setSessionToken(savedToken);
            if (cachedSess) {
              setCustomerSession({
                id: cachedSess.sessionId,
                tableId: cachedSess.tableId,
                tableNumber: cachedSess.tableNumber,
                effectiveTableId: cachedSess.effectiveTableId,
                effectiveTableNumber: cachedSess.effectiveTableNumber,
                customerName: cachedSess.customerName,
                customerPhone: cachedSess.customerPhone,
                language: cachedSess.language,
                createdAt: cachedSess.createdAt,
              });
              const [cachedCart, cachedOrds, cachedReqs] = await Promise.all([
                offlineDb.customerCarts.get(`${qrToken!}:${cachedSess.sessionId}`).catch(() => undefined),
                offlineDb.customerOrders
                  .where('customerSessionId')
                  .equals(cachedSess.sessionId)
                  .reverse()
                  .sortBy('createdAt')
                  .catch(() => []),
                offlineDb.orderRequests
                  .where('customerSessionId')
                  .equals(cachedSess.sessionId)
                  .toArray()
                  .catch(() => []),
              ]);
              if (cachedCart?.items) setCart(cachedCart.items);
              if (cachedOrds.length > 0) setOrders(cachedOrds);
              if (cachedReqs.length > 0) setOrderRequests(cachedReqs);
            }
            return;
          }
        }
        if (!cancelled) {
          setResolved(null);
          setError(err instanceof ApiError ? err.message : 'Unable to verify table QR code');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [qrToken, storageKey, createFreshGuestSession, loadCustomerOrders]);

  // Real-time Socket.IO connection for menu updates and own-session order tracking
  useEffect(() => {
    if (!sessionToken) return;
    const socket = createSocket({
      auth: { customerSessionToken: sessionToken },
      withCredentials: true,
    });
    socketRef.current = socket;

    socket.on('menu:updated', () => {
      apiRequest<PublicMenuResponse>('/api/public/menu')
        .then((m) => setMenu(m))
        .catch(() => undefined);
    });

    const upsertOrder = (incoming: CustomerOrder) => {
      if (incoming.customerSessionId !== customerSession?.id) return;
      setOrders((prev) => {
        const idx = prev.findIndex((o) => o.id === incoming.id);
        if (idx === -1) return [incoming, ...prev];
        const next = [...prev];
        next[idx] = incoming;
        return next;
      });
      // Strictly trigger payment popup ONLY when order reaches READY (never at ACCEPTED or PREPARING)
      if (
        incoming.status === 'READY' &&
        !triggeredReadyPopupsRef.current.has(incoming.id)
      ) {
        triggeredReadyPopupsRef.current.add(incoming.id);
        openPaymentForOrder(incoming.id, sessionToken);
      }
      // Strictly trigger feedback invitation ONLY when order reaches SERVED
      if (
        incoming.status === 'SERVED' &&
        !triggeredFeedbackPopupsRef.current.has(incoming.id) &&
        !submittedFeedbackOrderIds.has(incoming.id)
      ) {
        triggeredFeedbackPopupsRef.current.add(incoming.id);
        setActiveFeedbackOrder(incoming);
      }
    };

    const upsertBill = (incomingBill: BillSummary) => {
      setBills((prev) => {
        const idx = prev.findIndex((b) => b.id === incomingBill.id);
        if (idx === -1) return [incomingBill, ...prev];
        const next = [...prev];
        next[idx] = incomingBill;
        return next;
      });
      setActivePaymentBill((prev) =>
        prev && prev.id === incomingBill.id ? incomingBill : prev
      );
    };

    socket.on('order:created', upsertOrder);
    socket.on('order:updated', upsertOrder);
    socket.on('bill:updated', upsertBill);
    socket.on('payment:updated', (payload: { bill: BillSummary }) => {
      if (payload?.bill) upsertBill(payload.bill);
    });
    socket.on('payment-configs:updated', (methods: PaymentMethodConfig[]) => {
      setPaymentMethods(methods);
    });
    socket.on('order-request:updated', (incomingReq: OrderChangeRequestRecord) => {
      setOrderRequests((prev) => {
        const idx = prev.findIndex((r) => r.id === incomingReq.id);
        if (idx === -1) return [incomingReq, ...prev];
        const next = [...prev];
        next[idx] = incomingReq;
        return next;
      });
    });
    socket.on('connect', () => {
      loadCustomerOrders(sessionToken);
    });

    function onSyncApplied() {
      void loadCustomerOrders(sessionToken!);
      apiRequest<PublicMenuResponse>('/api/public/menu')
        .then((m) => setMenu(m))
        .catch(() => undefined);
    }
    window.addEventListener('rms:sync-applied', onSyncApplied);

    return () => {
      window.removeEventListener('rms:sync-applied', onSyncApplied);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [sessionToken, customerSession?.id, loadCustomerOrders, openPaymentForOrder, submittedFeedbackOrderIds]);

  // Persist customer cart isolated by table QR + customer session ID
  useEffect(() => {
    if (!qrToken || !customerSession?.id) return;
    const sessionKey = `${qrToken}:${customerSession.id}`;
    void offlineDb.customerCarts
      .put({
        sessionKey,
        qrToken,
        customerSessionId: customerSession.id,
        items: cart,
        updatedAt: new Date().toISOString(),
      })
      .catch(() => undefined);
  }, [cart, customerSession?.id, qrToken]);

  async function queueCustomerOrderOffline(
    mutationId: string,
    guest: { customerName: string; customerPhone: string }
  ) {
    const expectedItems = cart.map((c) => ({
      menuItemId: c.menuItem.id,
      expectedUnitPrice: getCartLineUnitPrice(c),
      expectedAddonsTotal: roundMoney(c.addonSnapshots.reduce((s, a) => s + a.price, 0)),
      expectedLineTotal: getCartLineTotal(c),
    }));
    const orderPayload = {
      clientMutationId: mutationId,
      expectedMenuVersion: menu?.menuVersion ?? 1,
      expectedItems,
      customerName: guest.customerName,
      customerPhone: guest.customerPhone,
      items: cart.map((c) => ({
        menuItemId: c.menuItem.id,
        sizeId: c.sizeId,
        spiceLevel: c.spiceLevel,
        addonIds: c.addonIds,
        quantity: c.quantity,
        specialInstructions: c.specialInstructions,
      })),
      cartItemsSnapshot: cart,
      itemsSummary: cart.map((c) => ({
        nameEn: c.menuItem.nameEn,
        nameNe: c.menuItem.nameNe,
        quantity: c.quantity,
        lineTotal: getCartLineTotal(c),
      })),
      estimatedTotal: roundMoney(cart.reduce((s, c) => s + getCartLineTotal(c), 0)),
    };

    await enqueueMutation({
      clientMutationId: mutationId,
      entityType: 'order',
      entityId: mutationId,
      operation: 'CUSTOMER_ORDER_CREATE',
      payload: orderPayload,
      actorType: 'CUSTOMER',
      customerSessionId: customerSession?.id ?? null,
      qrToken: qrToken ?? null,
      menuVersion: menu?.menuVersion ?? 1,
    });

    pendingMutationIdRef.current = null;
    setCustomerSession((prev) =>
      prev ? { ...prev, customerName: guest.customerName, customerPhone: guest.customerPhone } : prev
    );
    setCart([]);
    setCartOpen(false);
    setActiveView('orders');
    setOrderNotice(t.offlineSync.notConfirmedNotice);
  }

  function handleAddToCart(item: CustomerCartItem) {
    setCart((prev) => [...prev, item]);
    pendingMutationIdRef.current = null;
  }

  function handleUpdateCartQty(cartLineId: string, delta: number) {
    pendingMutationIdRef.current = null;
    setCart((prev) =>
      prev
        .map((c) => (c.cartLineId === cartLineId ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    );
  }

  function handleRemoveCartItem(cartLineId: string) {
    pendingMutationIdRef.current = null;
    setCart((prev) => prev.filter((c) => c.cartLineId !== cartLineId));
  }

  async function handleSubmitOrder(guest: { customerName: string; customerPhone: string }) {
    if (!sessionToken) throw new Error('Customer session missing');
    if (!pendingMutationIdRef.current) {
      pendingMutationIdRef.current = crypto.randomUUID();
    }
    const mutationId = pendingMutationIdRef.current;

    if (!isOnline || !navigator.onLine) {
      await queueCustomerOrderOffline(mutationId, guest);
      return;
    }

    const expectedItems = cart.map((c) => ({
      menuItemId: c.menuItem.id,
      expectedUnitPrice: getCartLineUnitPrice(c),
      expectedAddonsTotal: roundMoney(c.addonSnapshots.reduce((s, a) => s + a.price, 0)),
      expectedLineTotal: getCartLineTotal(c),
    }));

    try {
      const res = await apiRequest<{ order: CustomerOrder; duplicate: boolean }>(
        '/api/public/orders',
        {
          method: 'POST',
          headers: { 'X-Customer-Session': sessionToken },
          body: JSON.stringify({
            clientMutationId: mutationId,
            expectedMenuVersion: menu?.menuVersion ?? 1,
            expectedItems,
            customerName: guest.customerName,
            customerPhone: guest.customerPhone,
            items: cart.map((c) => ({
              menuItemId: c.menuItem.id,
              sizeId: c.sizeId,
              spiceLevel: c.spiceLevel,
              addonIds: c.addonIds,
              quantity: c.quantity,
              specialInstructions: c.specialInstructions,
            })),
          }),
        }
      );

      pendingMutationIdRef.current = null;
      setCustomerSession((prev) =>
        prev ? { ...prev, customerName: guest.customerName, customerPhone: guest.customerPhone } : prev
      );
      setOrders((prev) => {
        const next = prev.some((o) => o.id === res.order.id) ? prev : [res.order, ...prev];
        void offlineDb.customerOrders.put(res.order).catch(() => undefined);
        return next;
      });
      setCart([]);
      setCartOpen(false);
      setActiveView('orders');
      setOrderNotice(`Order ${res.order.orderNumber} placed!`);
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await queueCustomerOrderOffline(mutationId, guest);
        return;
      }
      throw err;
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle="Dine-In Menu" />
        <main className="mx-auto max-w-3xl space-y-4 px-4 py-6">
          <div className="h-24 animate-pulse rounded-3xl bg-white" />
          <div className="grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-44 animate-pulse rounded-3xl bg-white" />
            ))}
          </div>
        </main>
      </div>
    );
  }

  if (error || !resolved || !menu) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle="Dine-In Menu" />
        <main className="mx-auto max-w-md px-4 py-10">
          <div className="rounded-3xl border border-rose-200 bg-white p-6 text-center shadow-sm">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-rose-100 text-rose-700">
              <AlertTriangle className="h-6 w-6" />
            </div>
            <h1 className="font-display text-2xl font-bold text-stone-900">
              Invalid Table QR Code
            </h1>
            <p className="mt-2 text-xs text-rose-700">{error ?? 'Table could not be verified.'}</p>
            <Link
              to="/"
              className="mt-6 inline-block rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700"
            >
              Back
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const filteredItems = menu.items.filter((item) => {
    if (selectedCategoryId !== 'ALL' && item.categoryId !== selectedCategoryId) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        item.nameEn.toLowerCase().includes(q) ||
        item.nameNe.toLowerCase().includes(q) ||
        item.descriptionEn.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const cartItemCount = cart.reduce((s, c) => s + c.quantity, 0);
  const cartSubtotal = roundMoney(cart.reduce((s, c) => s + getCartLineTotal(c), 0));

  const queuedCustomerOrders: QueuedOfflineOrderView[] = outboxItems
    .filter(
      (o) =>
        o.operation === 'CUSTOMER_ORDER_CREATE' &&
        (o.status === 'QUEUED' || o.status === 'SYNCING' || o.status === 'CONFLICT' || o.status === 'FAILED') &&
        (!customerSession?.id || !o.customerSessionId || o.customerSessionId === customerSession.id)
    )
    .map((o) => {
      const p = JSON.parse(o.payloadJson) as {
        customerName?: string;
        itemsSummary?: Array<{ nameEn: string; nameNe: string; quantity: number; lineTotal: number }>;
        estimatedTotal?: number;
      };
      return {
        clientMutationId: o.clientMutationId,
        customerName: p.customerName ?? customerSession?.customerName ?? 'Guest',
        status: o.status as QueuedOfflineOrderView['status'],
        createdAt: o.createdAt,
        itemsSummary: p.itemsSummary ?? [],
        estimatedTotal: Number(p.estimatedTotal ?? 0),
        lastError: o.lastError,
        conflictDetail: o.conflictDetail,
      };
    });

  async function handleReviewOfflineOrderConflict(
    payload: Record<string, unknown>,
    clientMutationId?: string
  ) {
    if (clientMutationId) {
      await resolveConflict(clientMutationId, 'REVIEW_AND_RESUBMIT', 'Reviewing offline cart');
    }
    const latestMenu = await apiRequest<PublicMenuResponse>('/api/public/menu').catch(() => menu);
    if (latestMenu) setMenu(latestMenu);
    const snapshotItems = (payload.cartItemsSnapshot as CustomerCartItem[] | undefined) ?? [];
    if (snapshotItems.length > 0 && latestMenu) {
      const refreshedCart = snapshotItems
        .map((line) => {
          const fresh = latestMenu.items.find((m) => m.id === line.menuItem.id);
          if (!fresh || !fresh.isAvailable || !fresh.isActive) return null;
          return { ...line, menuItem: fresh };
        })
        .filter((x): x is CustomerCartItem => x !== null);
      setCart(refreshedCart);
      setCartOpen(true);
      setActiveView('menu');
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2] pb-28">
      <TopBar
        portalTitle={`${t.customer.tableLabel} ${resolved.tableNumber}`}
        customerSessionToken={sessionToken}
        onNavigateNotification={() => setActiveView('orders')}
        onReviewOrderConflict={(payload, mutId) =>
          void handleReviewOfflineOrderConflict(payload, mutId)
        }
      />

      <main className="mx-auto max-w-4xl px-4 py-4 sm:px-6 space-y-5">
        {/* Compact Table Banner + Switchers */}
        <section className="rounded-3xl border border-stone-200/80 bg-white p-4 shadow-xs sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[#1C1917] px-3 py-1 text-xs font-bold text-amber-200">
                  {t.customer.tableLabel} {resolved.tableNumber}
                </span>
                {resolved.mergedIntoTableNumber && (
                  <span className="rounded-full bg-purple-50 px-2.5 py-1 text-[11px] font-semibold text-purple-800">
                    Merged with Table {resolved.mergedIntoTableNumber}
                  </span>
                )}
                {resolved.label && (
                  <span className="text-xs text-stone-500">{resolved.label}</span>
                )}
              </div>
              <h1 className="mt-1.5 font-display text-2xl font-bold text-stone-900">
                {resolved.restaurant.restaurantName}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => qrToken && createFreshGuestSession(qrToken)}
                title={t.customer.newGuestSession}
                className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[11px] font-semibold text-stone-700 hover:bg-stone-100"
                data-testid="new-guest-session-btn"
              >
                <UserPlus className="h-3.5 w-3.5" />
                {t.customer.newGuestSession}
              </button>
              <div className="flex rounded-xl border border-stone-200 bg-stone-50 p-1">
                <button
                  type="button"
                  onClick={() => setActiveView('menu')}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                    activeView === 'menu' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
                  }`}
                >
                  {t.menu}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveView('orders')}
                  data-testid="my-orders-tab"
                  className={`inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-semibold ${
                    activeView === 'orders' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
                  }`}
                >
                  <ClipboardList className="h-3.5 w-3.5" />
                  {t.customer.myOrders} ({orders.length})
                </button>
              </div>
            </div>
          </div>
        </section>

        {orderNotice && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
            {orderNotice}
          </div>
        )}

        {activeView === 'orders' ? (
          <OrderTrackingPanel
            orders={orders}
            queuedOrders={queuedCustomerOrders}
            bills={bills}
            orderRequests={orderRequests}
            submittedFeedbackOrderIds={submittedFeedbackOrderIds}
            onPayOrder={(orderId) => openPaymentForOrder(orderId)}
            onViewReceipt={(billId) => openReceiptForBill(billId)}
            onLeaveFeedback={(ord) => setActiveFeedbackOrder(ord)}
            onRequestChange={(ord) => setActiveChangeRequestOrder(ord)}
            onReviewOfflineConflict={(mutId) => {
              const found = outboxItems.find((o) => o.clientMutationId === mutId);
              if (found) {
                void handleReviewOfflineOrderConflict(JSON.parse(found.payloadJson), mutId);
              }
            }}
            onDiscardOfflineOrder={(mutId) => void discardQueuedItem(mutId)}
          />
        ) : (
          <>
            {/* Search & Category Navigation */}
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t.customer.searchPlaceholder}
                  data-testid="customer-menu-search"
                  className="w-full rounded-2xl border border-stone-200 bg-white py-2.5 pl-10 pr-4 text-sm shadow-xs focus:border-amber-600 focus:outline-none"
                />
              </div>

              <div className="flex gap-2 overflow-x-auto pb-1">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId('ALL')}
                  className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                    selectedCategoryId === 'ALL'
                      ? 'bg-[#1C1917] text-amber-100'
                      : 'border border-stone-200 bg-white text-stone-700'
                  }`}
                >
                  {t.customer.allCategories}
                </button>
                {menu.categories.map((cat) => {
                  const catName = language === 'ne' && cat.nameNe ? cat.nameNe : cat.nameEn;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                        selectedCategoryId === cat.id
                          ? 'bg-[#1C1917] text-amber-100'
                          : 'border border-stone-200 bg-white text-stone-700'
                      }`}
                    >
                      {catName}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Menu Grid */}
            {filteredItems.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
                No dishes found matching your search.
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {filteredItems.map((item) => {
                  const name = language === 'ne' && item.nameNe ? item.nameNe : item.nameEn;
                  const desc =
                    language === 'ne' && item.descriptionNe
                      ? item.descriptionNe
                      : item.descriptionEn;
                  return (
                    <div
                      key={item.id}
                      data-testid={`menu-item-card-${item.id}`}
                      className={`flex gap-3.5 rounded-3xl border bg-white p-3.5 shadow-xs transition ${
                        item.isAvailable
                          ? 'border-stone-200 hover:border-amber-300'
                          : 'border-stone-200/70 bg-stone-50 opacity-75'
                      }`}
                    >
                      <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-2xl bg-stone-100">
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt={name}
                            className={`h-full w-full object-cover ${
                              !item.isAvailable ? 'grayscale' : ''
                            }`}
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-stone-300">
                            <Utensils className="h-7 w-7" />
                          </div>
                        )}
                        {!item.isAvailable && (
                          <span className="absolute inset-x-1 bottom-1 rounded-lg bg-stone-900/85 px-1.5 py-0.5 text-center text-[10px] font-bold text-white">
                            {t.customer.unavailable}
                          </span>
                        )}
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col justify-between">
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="truncate text-sm font-bold text-stone-900">{name}</h3>
                            <span className="shrink-0 text-sm font-bold text-amber-800">
                              Rs. {item.basePrice.toFixed(0)}
                            </span>
                          </div>
                          {desc && (
                            <p className="mt-0.5 line-clamp-2 text-[11px] text-stone-500">{desc}</p>
                          )}
                        </div>

                        <div className="mt-2 flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[11px] text-stone-400">
                            <Clock className="h-3 w-3" /> {item.prepTimeMinutes} {t.customer.prepTime}
                          </span>
                          <button
                            type="button"
                            disabled={!item.isAvailable}
                            onClick={() => setCustomizingItem(item)}
                            data-testid={`add-dish-${item.id}`}
                            className="inline-flex items-center gap-1 rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-semibold text-amber-100 transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:bg-stone-300 disabled:text-stone-500"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {item.isAvailable ? t.customer.addToCart : t.customer.unavailable}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>

      {/* Sticky Bottom Cart Bar */}
      {cartItemCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-stone-200 bg-white/95 p-3 backdrop-blur-md">
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              data-testid="open-cart-btn"
              className="flex w-full items-center justify-between rounded-2xl bg-[#1C1917] px-5 py-3.5 text-sm font-semibold text-amber-100 shadow-lg transition hover:bg-stone-800"
            >
              <span className="inline-flex items-center gap-2">
                <ShoppingBag className="h-4 w-4 text-amber-300" />
                {cartItemCount} item{cartItemCount > 1 ? 's' : ''} · {t.customer.cart}
              </span>
              <span>Rs. {cartSubtotal.toFixed(2)}</span>
            </button>
          </div>
        </div>
      )}

      {customizingItem && (
        <CustomizeDishModal
          item={customizingItem}
          onClose={() => setCustomizingItem(null)}
          onAdd={handleAddToCart}
        />
      )}

      {cartOpen && (
        <CartDrawerModal
          items={cart}
          billingConfig={menu.billingConfig}
          initialName={customerSession?.customerName ?? ''}
          initialPhone={customerSession?.customerPhone ?? ''}
          onClose={() => setCartOpen(false)}
          onUpdateQty={handleUpdateCartQty}
          onRemoveItem={handleRemoveCartItem}
          onSubmitOrder={handleSubmitOrder}
        />
      )}

      {activePaymentBill && sessionToken && (
        <CustomerPaymentModal
          bill={activePaymentBill}
          methods={paymentMethods}
          sessionToken={sessionToken}
          onClose={() => setActivePaymentBill(null)}
          onUpdated={(updatedBill) => {
            setActivePaymentBill(updatedBill);
            setBills((prev) => prev.map((b) => (b.id === updatedBill.id ? updatedBill : b)));
          }}
          onOpenReceipt={(billId) => {
            setActivePaymentBill(null);
            openReceiptForBill(billId);
          }}
        />
      )}

      {activeReceipt && (
        <ReceiptModal receipt={activeReceipt} onClose={() => setActiveReceipt(null)} />
      )}

      {activeFeedbackOrder && !activePaymentBill && sessionToken && (
        <CustomerFeedbackModal
          order={activeFeedbackOrder}
          sessionToken={sessionToken}
          onClose={() => setActiveFeedbackOrder(null)}
          onSubmitted={(rev) => {
            setSubmittedFeedbackOrderIds((prev) => new Set([...prev, rev.orderId]));
          }}
        />
      )}

      {activeChangeRequestOrder && sessionToken && (
        <OrderChangeRequestModal
          order={activeChangeRequestOrder}
          menuItems={menu.items}
          customerSessionToken={sessionToken}
          qrToken={qrToken}
          customerSessionId={customerSession?.id}
          onClose={() => setActiveChangeRequestOrder(null)}
          onSubmitted={(req) => {
            setOrderRequests((prev) => [req, ...prev.filter((r) => r.id !== req.id)]);
            setActiveChangeRequestOrder(null);
            setOrderNotice(`Request ${req.requestNumber} submitted for staff review.`);
          }}
          onQueuedOffline={() => {
            setActiveChangeRequestOrder(null);
            setOrderNotice(
              `${t.offlineSync.queuedBadge}: Order change request saved offline and will synchronize when connectivity returns.`
            );
          }}
        />
      )}
    </div>
  );
}
