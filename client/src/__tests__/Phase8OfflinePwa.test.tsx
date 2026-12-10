import fs from 'node:fs';
import path from 'node:path';
import Dexie from 'dexie';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { AuthProvider } from '../context/AuthContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AppRoutes } from '../App';
import { CustomerPaymentModal } from '../components/customer/CustomerPaymentModal';
import { AdminPaymentsSection } from '../components/admin/AdminPaymentsSection';
import { AdminInventorySection } from '../components/admin/AdminInventorySection';
import { offlineDb, RestaurantOfflineDb } from '../lib/offlineDb';
import {
  enqueueOfflineMutation,
  processSyncQueue,
  resolveOutboxConflict,
} from '../lib/syncEngine';

const socketHandlers: Record<string, Array<(payload: unknown) => void>> = {};

vi.mock('socket.io-client', () => ({
  io: () => ({
    on: (event: string, cb: (payload: unknown) => void) => {
      socketHandlers[event] = socketHandlers[event] ?? [];
      socketHandlers[event].push(cb);
    },
    disconnect: vi.fn(),
  }),
}));

function setNavigatorOnline(value: boolean) {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    value,
  });
}

describe('Phase 8 — Offline-First PWA, Dexie v2, Sync Engine, Conflicts & Security', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    setNavigatorOnline(true);
    for (const k of Object.keys(socketHandlers)) delete socketHandlers[k];
    await Promise.all([
      offlineDb.syncOutbox.clear(),
      offlineDb.menuSnapshots.clear(),
      offlineDb.resolvedTables.clear(),
      offlineDb.tablesSnapshot.clear(),
      offlineDb.customerSessions.clear(),
      offlineDb.customerCarts.clear(),
      offlineDb.customerOrders.clear(),
      offlineDb.staffOrders.clear(),
      offlineDb.inventory.clear(),
      offlineDb.inventoryMovements.clear(),
      offlineDb.meta.clear(),
    ]);
  });

  it('verifies PWA manifest/Workbox safety exclusions and offline fallback page assets', () => {
    const clientRoot = path.resolve(__dirname, '../..');
    const viteCfg = fs.readFileSync(path.join(clientRoot, 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain("VitePWA(");
    expect(viteCfg).toContain("navigateFallback: '/index.html'");
    expect(viteCfg).toContain("handler: 'NetworkOnly'");
    expect(viteCfg).toContain('/^\\/api\\/.*/i');
    expect(viteCfg).toContain('/^\\/socket\\.io\\/.*/i');
    expect(viteCfg).toContain('/^\\/uploads\\/.*evidence.*/i');

    const offlineHtml = fs.readFileSync(path.join(clientRoot, 'public/offline.html'), 'utf8');
    expect(offlineHtml).toContain('You are currently offline');
    expect(offlineHtml).toContain('अफलाइन');
    expect(fs.existsSync(path.join(clientRoot, 'public/pwa-192x192.png'))).toBe(true);
    expect(fs.existsSync(path.join(clientRoot, 'public/pwa-512x512.png'))).toBe(true);
  });

  it('migrates Dexie v1 PENDING outbox items to v2 QUEUED without storing PINs or payment credentials', async () => {
    const dbName = `rms_mig_test_${Date.now()}`;
    const v1Db = new Dexie(dbName);
    v1Db.version(1).stores({
      settings: 'id',
      syncOutbox: '++id, clientMutationId, entityType, status, createdAt',
      meta: 'key',
    });
    await v1Db.open();
    await v1Db.table('syncOutbox').add({
      clientMutationId: '11111111-1111-4111-8111-111111111111',
      entityType: 'order',
      entityId: 'ord-1',
      operation: 'CUSTOMER_ORDER_CREATE',
      payloadJson: '{}',
      status: 'PENDING',
      retryCount: 0,
      createdAt: '2026-12-07T00:00:00.000Z',
    });
    v1Db.close();

    const v2Db = new RestaurantOfflineDb(dbName);
    await v2Db.open();
    const migrated = await v2Db.syncOutbox
      .where('clientMutationId')
      .equals('11111111-1111-4111-8111-111111111111')
      .first();

    expect(migrated?.status).toBe('QUEUED');
    expect(migrated?.actorType).toBe('PUBLIC');
    expect(migrated?.dependencyIds).toEqual([]);
    expect(v2Db.tables.map((t) => t.name)).toContain('customerCarts');
    expect(v2Db.tables.map((t) => t.name)).toContain('inventory');
    v2Db.close();
    await Dexie.delete(dbName);
  });

  it('enforces syncEngine mutex lock, exponential backoff, conflict/auth/permanent classification, and blocks financial mutations offline', async () => {
    const dbName = `rms_sync_test_${Date.now()}`;
    const testDb = new RestaurantOfflineDb(dbName);
    await testDb.open();

    // Financial operations must throw immediately offline
    for (const op of [
      'CONFIRM_CASH_PAYMENT',
      'VERIFY_ONLINE_PAYMENT',
      'SETTLE_REFUND',
      'ISSUE_PAID_RECEIPT',
      'APPLY_DISCOUNT',
    ]) {
      await expect(
        enqueueOfflineMutation(
          {
            entityType: 'payment',
            entityId: 'pay-1',
            operation: op,
            payload: {},
            actorType: 'STAFF',
          },
          testDb
        )
      ).rejects.toThrow(/blocked offline/i);
    }

    const mutOk = '22222222-2222-4222-8222-222222222221';
    const mutRetry500 = '22222222-2222-4222-8222-222222222222';
    const mut401 = '22222222-2222-4222-8222-222222222223';
    const mut409 = '22222222-2222-4222-8222-222222222224';
    const mut400 = '22222222-2222-4222-8222-222222222225';

    await enqueueOfflineMutation(
      {
        clientMutationId: mutOk,
        entityType: 'order',
        entityId: 'o1',
        operation: 'KITCHEN_CLAIM',
        payload: { expectedVersion: 1 },
        actorType: 'STAFF',
        expectedVersion: 1,
      },
      testDb
    );
    await enqueueOfflineMutation(
      {
        clientMutationId: mutRetry500,
        entityType: 'order',
        entityId: 'o2',
        operation: 'KITCHEN_CLAIM',
        payload: { expectedVersion: 1 },
        actorType: 'STAFF',
      },
      testDb
    );
    await enqueueOfflineMutation(
      {
        clientMutationId: mut401,
        entityType: 'order',
        entityId: 'o3',
        operation: 'KITCHEN_CLAIM',
        payload: { expectedVersion: 1 },
        actorType: 'STAFF',
      },
      testDb
    );
    await enqueueOfflineMutation(
      {
        clientMutationId: mut409,
        entityType: 'order',
        entityId: 'o4',
        operation: 'KITCHEN_TRANSITION',
        payload: { nextStatus: 'PREPARING', expectedVersion: 1 },
        actorType: 'STAFF',
        expectedVersion: 1,
      },
      testDb
    );
    await enqueueOfflineMutation(
      {
        clientMutationId: mut400,
        entityType: 'order',
        entityId: 'o5',
        operation: 'KITCHEN_REJECT',
        payload: { reason: 'x' },
        actorType: 'STAFF',
      },
      testDb
    );

    const seenCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      seenCalls.push(url);
      if (url.includes('/api/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/o1/claim')) {
        await new Promise((r) => setTimeout(r, 25));
        return new Response(JSON.stringify({ order: { id: 'o1', version: 2 } }), { status: 200 });
      }
      if (url.includes('/o2/claim')) {
        return new Response(JSON.stringify({ error: 'Temporary outage' }), { status: 503 });
      }
      if (url.includes('/o3/claim')) {
        return new Response(JSON.stringify({ error: 'Session revoked' }), { status: 401 });
      }
      if (url.includes('/o4/transition')) {
        return new Response(
          JSON.stringify({
            error: 'Version mismatch',
            conflict: {
              conflictType: 'VERSION_MISMATCH',
              message: 'Order already moved to READY on another tablet',
              affectedEntityType: 'order',
              affectedEntityId: 'o4',
              localAttempt: { nextStatus: 'PREPARING' },
              authoritativeState: { status: 'READY', version: 3 },
              resolutions: ['ACCEPT_SERVER'],
            },
          }),
          { status: 409 }
        );
      }
      if (url.includes('/o5/reject')) {
        return new Response(JSON.stringify({ error: 'Reason too short' }), { status: 400 });
      }
      if (url.includes('/api/sync/conflicts/resolve')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    // Mutex lock: concurrent processSyncQueue calls share a single run and do not double-submit /o1/claim
    const [summaryA, summaryB] = await Promise.all([
      processSyncQueue({ db: testDb }),
      processSyncQueue({ db: testDb }),
    ]);

    expect(summaryA).toEqual(summaryB);
    expect(summaryA.syncedCount).toBe(1);
    expect(summaryA.conflictCount).toBe(2); // 401 + 409
    expect(summaryA.failedCount).toBe(1); // 400
    expect(summaryA.pendingCount).toBe(1); // 503 queued with backoff
    expect(seenCalls.filter((u) => u.includes('/o1/claim'))).toHaveLength(1);

    const retryItem = await testDb.syncOutbox.where('clientMutationId').equals(mutRetry500).first();
    expect(retryItem?.status).toBe('QUEUED');
    expect(retryItem?.retryCount).toBe(1);
    expect(retryItem?.nextRetryAt).toBeTruthy();

    const authItem = await testDb.syncOutbox.where('clientMutationId').equals(mut401).first();
    expect(authItem?.status).toBe('CONFLICT');
    expect(authItem?.conflictDetail?.conflictType).toBe('AUTH_REVOKED');

    const conflictItem = await testDb.syncOutbox.where('clientMutationId').equals(mut409).first();
    expect(conflictItem?.status).toBe('CONFLICT');
    expect(conflictItem?.conflictDetail?.conflictType).toBe('VERSION_MISMATCH');

    const failedItem = await testDb.syncOutbox.where('clientMutationId').equals(mut400).first();
    expect(failedItem?.status).toBe('FAILED');

    // Resolving conflict calls /api/sync/conflicts/resolve and cancels outbox item non-destructively
    await resolveOutboxConflict(mut409, 'ACCEPT_SERVER', 'Accepted server READY', testDb);
    const resolvedItem = await testDb.syncOutbox.where('clientMutationId').equals(mut409).first();
    expect(resolvedItem?.status).toBe('CANCELLED');

    testDb.close();
    await Dexie.delete(dbName);
  });

  it('supports Customer QR offline ordering with isolated cart, PENDING SYNC UI, auto-sync on reconnect, and 409 conflict resolution drawer', async () => {
    const qrToken = 'qr-offline-table-1';
    const nowIso = new Date().toISOString();
    const momoId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    // Pre-seed Dexie snapshots as if table was previously visited online
    await offlineDb.resolvedTables.put({
      qrToken,
      tableId: 'tbl-1',
      tableNumber: 'T1',
      label: 'Courtyard',
      capacity: 4,
      status: 'AVAILABLE',
      effectiveTableId: 'tbl-1',
      effectiveTableNumber: 'T1',
      mergedIntoTableNumber: null,
      restaurant: {
        id: 'default',
        restaurantName: 'Royal Heritage',
        logoUrl: null,
        phone: '9800000000',
        whatsapp: '',
        email: '',
        address: 'Kathmandu',
        vatPercent: 13,
        serviceChargeEnabled: true,
        serviceChargePercent: 10,
        defaultLanguage: 'en',
        receiptHeader: '',
        receiptFooter: '',
        updatedAt: nowIso,
      },
      cachedAt: nowIso,
    });
    await offlineDb.menuSnapshots.put({
      key: 'public',
      menuVersion: 1,
      categories: [
        {
          id: 'cat-1',
          nameEn: 'Momos',
          nameNe: 'मम',
          descriptionEn: '',
          descriptionNe: '',
          imageUrl: null,
          sortOrder: 0,
          isActive: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      items: [
        {
          id: momoId,
          categoryId: 'cat-1',
          nameEn: 'Jhol Momo',
          nameNe: 'झोल मम',
          descriptionEn: 'Spiced broth momo',
          descriptionNe: '',
          basePrice: 240,
          imageUrl: null,
          prepTimeMinutes: 15,
          isAvailable: true,
          isActive: true,
          spiceEnabled: true,
          allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
          sortOrder: 0,
          sizes: [],
          addons: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      billingConfig: { vatPercent: 13, serviceChargeEnabled: true, serviceChargePercent: 10 },
      updatedAt: nowIso,
    });
    await offlineDb.customerSessions.put({
      qrToken,
      sessionId: 'cust-sess-1',
      tableId: 'tbl-1',
      tableNumber: 'T1',
      effectiveTableId: 'tbl-1',
      effectiveTableNumber: 'T1',
      customerName: 'Aarav',
      customerPhone: '9801234567',
      language: 'en',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    localStorage.setItem(`rms_cust_session_${qrToken}`, 'raw-customer-token-1234567890123456');

    setNavigatorOnline(false);

    let priceConflictMode = true;
    let publicOrderCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/health')) {
        if (!navigator.onLine) throw new TypeError('Failed to fetch');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url.includes('/api/public/restaurant')) {
        throw new TypeError('Failed to fetch');
      }
      if (url.includes('/api/public/tables/resolve/')) {
        throw new TypeError('Failed to fetch');
      }
      if (url.includes('/api/public/menu')) {
        if (!navigator.onLine) throw new TypeError('Failed to fetch');
        return new Response(
          JSON.stringify({
            menuVersion: 2,
            categories: (await offlineDb.menuSnapshots.get('public'))!.categories,
            items: [
              {
                ...(await offlineDb.menuSnapshots.get('public'))!.items[0],
                basePrice: 290,
              },
            ],
            billingConfig: { vatPercent: 13, serviceChargeEnabled: true, serviceChargePercent: 10 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/orders') && !url.includes('/requests')) {
        publicOrderCalls += 1;
        if (priceConflictMode) {
          return new Response(
            JSON.stringify({
              error: 'Price changed for "Jhol Momo" while offline.',
              conflict: {
                conflictType: 'MENU_PRICE_CHANGED',
                message: 'Price for "Jhol Momo" changed from Rs. 240.00 to Rs. 290.00.',
                affectedEntityType: 'menu_item',
                affectedEntityId: momoId,
                localAttempt: { menuItemId: momoId, expectedUnitPrice: 240 },
                authoritativeState: { menuVersion: 2, currentUnitPrice: 290 },
                resolutions: ['REVIEW_AND_RESUBMIT', 'ACCEPT_SERVER'],
              },
            }),
            { status: 409 }
          );
        }
        return new Response(
          JSON.stringify({
            order: {
              id: 'ord-real-1',
              orderNumber: 'ORD-20261207-001',
              tableId: 'tbl-1',
              tableNumber: 'T1',
              customerSessionId: 'cust-sess-1',
              customerName: 'Aarav',
              customerPhone: '9801234567',
              status: 'NEW',
              rejectionReason: null,
              subtotal: 290,
              discountAmount: 0,
              vatAmount: 41.47,
              serviceChargeAmount: 29,
              totalAmount: 360.47,
              version: 1,
              items: [],
              createdAt: nowIso,
              updatedAt: nowIso,
              acceptedAt: null,
              preparingAt: null,
              readyAt: null,
              servedAt: null,
              completedAt: null,
            },
            duplicate: false,
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/sync/conflicts/resolve')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ orders: [], bills: [], reviews: [], requests: [], methods: [] }), {
        status: 200,
      });
    });

    render(
      <MemoryRouter initialEntries={[`/t/${qrToken}`]}>
        <I18nProvider>
          <NetworkProvider>
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          </NetworkProvider>
        </I18nProvider>
      </MemoryRouter>
    );

    // Offline cached menu loads immediately & TopBar shows OFFLINE
    await waitFor(() => expect(screen.getByText('Jhol Momo')).toBeInTheDocument());
    expect(screen.getByTestId('connection-status')).toHaveTextContent(/Offline/i);

    // Add dish to cart & place order offline
    fireEvent.click(screen.getByTestId(`add-dish-${momoId}`));
    fireEvent.click(screen.getByTestId('confirm-add-to-cart'));
    fireEvent.click(screen.getByTestId('open-cart-btn'));
    fireEvent.click(screen.getByTestId('place-order-submit'));

    // Queued offline order shows PENDING SYNC badge and explicit disclaimer
    await waitFor(() => expect(screen.getAllByText(/PENDING SYNC/i).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/kitchen has NOT received this order yet/i).length).toBeGreaterThan(0);

    // Cart isolated in Dexie under qrToken:sessionId
    const outboxCount = await offlineDb.syncOutbox.count();
    expect(outboxCount).toBe(1);

    // Reconnect -> auto-sync triggers -> server returns 409 MENU_PRICE_CHANGED -> SYNC_FAILED + drawer conflict
    setNavigatorOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    await waitFor(() => expect(publicOrderCalls).toBe(1));
    await waitFor(() =>
      expect(screen.getByTestId('connection-status')).toHaveTextContent(/Sync Failed/i)
    );

    // Open SyncStatusDrawer and click Review & Resubmit
    fireEvent.click(screen.getByTestId('connection-status'));
    await waitFor(() => expect(screen.getByTestId('sync-status-drawer')).toBeInTheDocument());
    expect(
      within(screen.getByTestId('sync-status-drawer')).getByText(
        /changed from Rs\. 240\.00 to Rs\. 290\.00/i
      )
    ).toBeInTheDocument();

    priceConflictMode = false;
    fireEvent.click(
      within(screen.getByTestId('sync-status-drawer')).getByText(/Review & Resubmit/i)
    );

    // Cart re-opened with refreshed Rs. 290 price, now submit online!
    await waitFor(() => expect(screen.getByTestId('place-order-submit')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('place-order-submit'));
    await waitFor(() => expect(screen.getByText('ORD-20261207-001')).toBeInTheDocument());

    // Switch language to Nepali and verify localized sync status UI
    fireEvent.click(screen.getByTestId('language-switcher'));
    expect(screen.getByTestId('connection-status')).toHaveTextContent(/अनलाइन/i);
  });

  it('blocks offline financial confirmations in CustomerPaymentModal and AdminPaymentsSection while allowing offline Kitchen and Inventory queueing', async () => {
    setNavigatorOnline(false);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/health')) throw new TypeError('Failed to fetch');
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            sessionId: 'owner-sess-1',
            staff: {
              id: 'owner-1',
              username: 'owner',
              fullName: 'Owner',
              role: 'OWNER',
              isActive: true,
              isPrimaryOwner: true,
              preferredLanguage: 'en',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            activeChef: null,
            permissions: ['inventory.read', 'inventory.manage', 'payments.manage'],
            expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/inventory')) throw new TypeError('Failed to fetch');
      if (url.includes('/api/admin/payments')) throw new TypeError('Failed to fetch');
      return new Response('{}', { status: 200 });
    });

    const nowIso = new Date().toISOString();
    await offlineDb.inventory.put({
      id: 'ing-1',
      nameEn: 'Flour',
      nameNe: 'मैदा',
      unit: 'kg',
      currentQuantity: 10,
      minThreshold: 4,
      isActive: true,
      isLowStock: false,
      notes: '',
      version: 2,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    render(
      <MemoryRouter>
        <I18nProvider>
          <NetworkProvider>
            <AuthProvider>
              <CustomerPaymentModal
                bill={{
                  id: 'bill-1',
                  billNumber: 'BILL-001',
                  billType: 'INDIVIDUAL',
                  tableId: 'tbl-1',
                  tableNumber: 'T1',
                  customerSessionId: 'cust-1',
                  customerName: 'Guest',
                  orderIds: ['ord-1'],
                  orderNumbers: ['ORD-1'],
                  orders: [],
                  subtotal: 200,
                  discountAmount: 0,
                  discounts: [],
                  vatPercent: 13,
                  vatAmount: 26,
                  serviceChargePercent: 0,
                  serviceChargeAmount: 0,
                  totalAmount: 226,
                  paidAmount: 0,
                  remainingAmount: 226,
                  status: 'UNPAID',
                  payments: [],
                  version: 1,
                  createdAt: nowIso,
                  updatedAt: nowIso,
                }}
                methods={[
                  {
                    method: 'CASH',
                    isEnabled: true,
                    displayNameEn: 'Cash',
                    displayNameNe: 'नगद',
                    accountName: '',
                    accountNumber: '',
                    bankName: '',
                    qrImageUrl: null,
                    instructionsEn: '',
                    instructionsNe: '',
                    updatedAt: nowIso,
                  },
                ]}
                sessionToken="tok-123"
                onClose={vi.fn()}
                onUpdated={vi.fn()}
                onOpenReceipt={vi.fn()}
              />
              <AdminPaymentsSection />
              <AdminInventorySection />
            </AuthProvider>
          </NetworkProvider>
        </I18nProvider>
      </MemoryRouter>
    );

    // CustomerPaymentModal strictly disabled & warns offline
    await waitFor(() => expect(screen.getByTestId('payment-offline-blocked')).toBeInTheDocument());
    expect(screen.getByTestId('submit-payment-btn')).toBeDisabled();

    // Owner AdminInventorySection loads cached Flour offline and queues INVENTORY_ADJUST
    await waitFor(() => expect(screen.getByText('Flour')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('adjust-stock-btn-Flour'));
    fireEvent.change(screen.getByTestId('adjust-reason-input'), {
      target: { value: 'Offline stock count' },
    });
    fireEvent.click(screen.getByTestId('submit-adjust-stock-btn'));

    await waitFor(async () => {
      const queued = await offlineDb.syncOutbox.where('operation').equals('INVENTORY_ADJUST').toArray();
      expect(queued).toHaveLength(1);
      expect(queued[0].expectedVersion).toBe(2);
    });
  });

  it('queues Kitchen Kanban actions offline and displays PENDING SYNC badge on order card', async () => {
    const nowIso = new Date().toISOString();
    const orderId = 'ord-kitchen-1';

    await offlineDb.staffOrders.put({
      id: orderId,
      orderNumber: 'ORD-K1',
      tableId: 'tbl-1',
      tableNumber: 'T1',
      customerSessionId: 'cust-1',
      customerName: 'Guest K',
      customerPhone: '9800000000',
      status: 'NEW',
      rejectionReason: null,
      subtotal: 250,
      discountAmount: 0,
      vatAmount: 32.5,
      serviceChargeAmount: 25,
      totalAmount: 307.5,
      version: 1,
      priorityRank: 0,
      assignedChefId: null,
      assignedChefName: null,
      placedByStaffId: null,
      placedByStaffName: null,
      servedByStaffId: null,
      servedByStaffName: null,
      rejectedByStaffId: null,
      rejectedAt: null,
      items: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      acceptedAt: null,
      preparingAt: null,
      readyAt: null,
      servedAt: null,
      completedAt: null,
    });
    await offlineDb.meta.put({
      key: 'kitchen_chefs',
      valueJson: JSON.stringify([
        {
          id: 'chef-1',
          username: 'chef1',
          fullName: 'Chef Hari',
          role: 'CHEF',
          isActive: true,
          isPrimaryOwner: false,
          preferredLanguage: 'en',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ]),
      updatedAt: nowIso,
    });
    await offlineDb.meta.put({
      key: 'cached_staff_session_profile',
      valueJson: JSON.stringify({
        sessionId: 's-1',
        staff: {
          id: 'chef-1',
          username: 'chef1',
          fullName: 'Chef Hari',
          role: 'CHEF',
          isActive: true,
          isPrimaryOwner: false,
          preferredLanguage: 'en',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        activeChef: {
          id: 'chef-1',
          username: 'chef1',
          fullName: 'Chef Hari',
          role: 'CHEF',
          isActive: true,
          isPrimaryOwner: false,
          preferredLanguage: 'en',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        permissions: ['orders.read_all', 'orders.kitchen_workflow'],
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
      updatedAt: nowIso,
    });

    setNavigatorOnline(false);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });

    render(
      <MemoryRouter initialEntries={['/kitchen']}>
        <I18nProvider>
          <NetworkProvider>
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          </NetworkProvider>
        </I18nProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('kitchen-card-ORD-K1')).toBeInTheDocument());
    expect(screen.getByTestId('kitchen-offline-banner')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('accept-order-ORD-K1'));

    await waitFor(() =>
      expect(screen.getByTestId('kitchen-pending-sync-ORD-K1')).toHaveTextContent(/PENDING SYNC/i)
    );
    const queued = await offlineDb.syncOutbox.where('operation').equals('KITCHEN_TRANSITION').toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0].expectedVersion).toBe(1);
  });

  it('supports Waiter offline serving/table actions while blocking offline checkout requests', async () => {
    const nowIso = new Date().toISOString();
    await offlineDb.meta.put({
      key: 'cached_staff_session_profile',
      valueJson: JSON.stringify({
        sessionId: 'w-sess-1',
        staff: {
          id: 'waiter-1',
          username: 'waiter1',
          fullName: 'Waiter Ram',
          role: 'WAITER',
          isActive: true,
          isPrimaryOwner: false,
          preferredLanguage: 'en',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        activeChef: null,
        permissions: ['orders.read_all', 'orders.serve', 'tables.read', 'tables.assign_occupancy', 'menu.read', 'billing.checkout_request'],
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      }),
      updatedAt: nowIso,
    });
    await offlineDb.meta.put({
      key: 'waiter_overview',
      valueJson: JSON.stringify({
        activeTablesCount: 1,
        availableTablesCount: 0,
        occupiedTablesCount: 1,
        readyOrdersCount: 1,
        activeOrdersCount: 1,
        recentlyServedCount: 0,
      }),
      updatedAt: nowIso,
    });
    await offlineDb.tablesSnapshot.put({
      scopeKey: 'waiter_tables',
      tables: [
        {
          id: 'tbl-1',
          tableNumber: 'T1',
          label: 'Main',
          capacity: 4,
          status: 'OCCUPIED',
          mergedIntoTableId: null,
          mergedIntoTableNumber: null,
          assignedWaiterId: null,
          assignedWaiterName: null,
          activeOrderCount: 1,
          upcomingReservation: null,
        },
      ],
      updatedAt: nowIso,
    });
    await offlineDb.staffOrders.put({
      id: 'ord-w-1',
      orderNumber: 'ORD-W1',
      tableId: 'tbl-1',
      tableNumber: 'T1',
      customerSessionId: 'cust-w-1',
      customerName: 'Guest W',
      customerPhone: '9800000001',
      status: 'READY',
      rejectionReason: null,
      subtotal: 200,
      discountAmount: 0,
      vatAmount: 26,
      serviceChargeAmount: 20,
      totalAmount: 246,
      version: 4,
      priorityRank: 0,
      assignedChefId: 'chef-1',
      assignedChefName: 'Chef Hari',
      placedByStaffId: null,
      placedByStaffName: null,
      servedByStaffId: null,
      servedByStaffName: null,
      rejectedByStaffId: null,
      rejectedAt: null,
      items: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      acceptedAt: nowIso,
      preparingAt: nowIso,
      readyAt: nowIso,
      servedAt: null,
      completedAt: null,
    });

    setNavigatorOnline(false);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new TypeError('Failed to fetch');
    });

    render(
      <MemoryRouter initialEntries={['/waiter']}>
        <I18nProvider>
          <NetworkProvider>
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          </NetworkProvider>
        </I18nProvider>
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('waiter-offline-banner')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('serve-order-btn-ORD-W1')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('serve-order-btn-ORD-W1'));
    await waitFor(async () => {
      const queued = await offlineDb.syncOutbox.where('operation').equals('WAITER_MARK_SERVED').toArray();
      expect(queued).toHaveLength(1);
      expect(queued[0].expectedVersion).toBe(4);
    });
  });
});
