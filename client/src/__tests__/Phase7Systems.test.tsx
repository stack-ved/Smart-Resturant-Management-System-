import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AuthProvider } from '../context/AuthContext';
import { AppRoutes } from '../App';
import { OrderRequestsPanel } from '../components/staff/OrderRequestsPanel';
import { OrderTrackingPanel } from '../components/customer/OrderTrackingPanel';
import { OrderChangeRequestModal } from '../components/customer/OrderChangeRequestModal';
import { useState } from 'react';
import type { CustomerOrder, MenuItem, OrderChangeRequestRecord } from '@rms/shared';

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

describe('Phase 7 — Inventory, Financial Reports, Notification Center & Customer Order Request UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    for (const k of Object.keys(socketHandlers)) delete socketHandlers[k];
  });

  function mockOwnerSessionFetch() {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/public/restaurant')) {
        return new Response(
          JSON.stringify({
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
            updatedAt: new Date().toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/auth/me')) {
        return new Response(
          JSON.stringify({
            sessionId: 'sess-1',
            staff: {
              id: 'owner-1',
              username: 'owner',
              fullName: 'Owner Dai',
              role: 'OWNER',
              isActive: true,
              isPrimaryOwner: true,
              preferredLanguage: 'en',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            activeChef: null,
            permissions: [
              'inventory.read',
              'inventory.manage',
              'reports.financial.read',
              'orders.request_review',
            ],
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/overview')) {
        return new Response(
          JSON.stringify({
            totalOrders: 12,
            activeOrders: 2,
            completedOrders: 10,
            occupiedTables: 1,
            availableTables: 4,
            mergedTables: 0,
            totalActiveTables: 5,
            todayRevenue: 4500,
            pendingPayments: 500,
            receivedPayments: 4500,
            lowStockIngredients: 1,
            averageRating: 4.8,
            totalReviews: 5,
            activeStaffCount: 4,
            totalStaffCount: 4,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/audit-logs')) {
        return new Response(JSON.stringify({ logs: [] }), { status: 200 });
      }
      if (url.includes('/api/staff/notifications')) {
        return new Response(
          JSON.stringify({
            notifications: [
              {
                id: 'notif-1',
                targetRole: 'ADMIN',
                targetStaffId: null,
                targetCustomerSessionId: null,
                type: 'LOW_STOCK_ALERT',
                titleEn: 'Low Stock: Basmati Rice',
                titleNe: 'कम स्टक: बासमती चामल',
                messageEn: 'Basmati Rice is at 2 kg (threshold: 5 kg).',
                messageNe: '',
                payload: {},
                entityType: 'ingredient',
                entityId: 'ing-1',
                isRead: false,
                readAt: null,
                createdAt: new Date().toISOString(),
              },
            ],
            unreadCount: 1,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/inventory')) {
        return new Response(
          JSON.stringify({
            ingredients: [
              {
                id: 'ing-1',
                nameEn: 'Basmati Rice',
                nameNe: 'बासमती चामल',
                unit: 'kg',
                currentQuantity: 2,
                minThreshold: 5,
                isActive: true,
                isLowStock: true,
                notes: 'Dry store',
                version: 1,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
            activeAlerts: [
              {
                id: 'al-1',
                ingredientId: 'ing-1',
                ingredientNameEn: 'Basmati Rice',
                ingredientNameNe: 'बासमती चामल',
                unit: 'kg',
                currentQuantity: 2,
                thresholdQuantity: 5,
                triggeredQuantity: 2,
                status: 'ACTIVE',
                triggeredAt: new Date().toISOString(),
                resolvedAt: null,
                updatedAt: new Date().toISOString(),
              },
            ],
            alerts: [],
            movements: [],
            lowStockCount: 1,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/reports/financial')) {
        return new Response(
          JSON.stringify({
            report: {
              period: 'DAILY',
              startDate: '2026-12-07',
              endDate: '2026-12-07',
              timezoneRule: 'UTC calendar dates matching persisted ISO-8601 timestamps.',
              filters: { paymentMethod: null, billStatus: null },
              grossSales: 5000,
              discountsTotal: 200,
              netSalesBeforeTax: 4800,
              serviceChargesCollected: 480,
              vatCollected: 686.4,
              serviceChargesBilled: 480,
              vatBilled: 686.4,
              totalBilledSales: 5966.4,
              totalPaymentsReceived: 5966.4,
              pendingPaymentsAmount: 0,
              unpaidBillsAmount: 0,
              unpaidBillsCount: 0,
              paidBillsCount: 4,
              voidedBillsCount: 1,
              voidedBillsExcludedAmount: 350,
              rejectedPaymentsExcludedCount: 0,
              rejectedPaymentsExcludedAmount: 0,
              refundPendingTotal: 0,
              additionalPaymentDueTotal: 0,
              orderCount: 4,
              averageOrderValue: 1491.6,
              paymentMethodBreakdown: {
                ESEWA: 3966.4,
                KHALTI: 0,
                CASH: 2000,
                BANK_TRANSFER: 0,
              },
              dailySeries: [],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/financial-adjustments')) {
        return new Response(JSON.stringify({ adjustments: [] }), { status: 200 });
      }
      if (url.includes('/api/staff/order-requests')) {
        return new Response(JSON.stringify({ requests: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
  }

  it('renders Owner Inventory, Financial Reports (without profit labels), and Notification Bell drawer', async () => {
    mockOwnerSessionFetch();

    render(
      <I18nProvider>
        <NetworkProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={['/admin']}>
              <AppRoutes />
            </MemoryRouter>
          </AuthProvider>
        </NetworkProvider>
      </I18nProvider>
    );

    // Overview shows low-stock banner + notification unread badge
    const lowBanner = await screen.findByTestId('overview-low-stock-banner');
    expect(lowBanner.textContent).toContain('1');
    expect(screen.getByTestId('notification-unread-badge').textContent).toBe('1');

    // Open Notification Bell drawer and verify real notification content
    fireEvent.click(screen.getByTestId('notification-bell-btn'));
    const drawer = await screen.findByTestId('notification-drawer');
    expect(drawer.textContent).toContain('Low Stock: Basmati Rice');

    // Switch to Inventory tab
    fireEvent.click(screen.getByTestId('admin-nav-inventory'));
    const invSection = await screen.findByTestId('admin-inventory-section');
    expect(invSection.textContent).toContain('Basmati Rice');
    expect(screen.getByTestId('inventory-low-stock-banner')).toBeTruthy();

    // Switch to Financial Reports tab
    fireEvent.click(screen.getByTestId('admin-nav-reports'));
    const reportsSection = await screen.findByTestId('admin-reports-section');
    expect(screen.getByTestId('metric-gross-sales').textContent).toContain('5000.00');
    expect(screen.getByTestId('metric-payments-received').textContent).toContain('5966.40');
    // Strictly never label revenue as "profit"
    expect(reportsSection.textContent?.toLowerCase()).not.toContain('profit');

    // Live Socket.IO notification increments unread badge
    await act(async () => {
      socketHandlers['notification:new']?.forEach((cb) =>
        cb({
          id: 'notif-live-2',
          targetRole: 'ADMIN',
          targetStaffId: null,
          targetCustomerSessionId: null,
          type: 'ORDER_CHANGE_REQUESTED',
          titleEn: 'Cancel Request (ORD-99)',
          titleNe: '',
          messageEn: 'Table T3 requested cancel',
          messageNe: '',
          payload: {},
          entityType: 'order_request',
          entityId: 'req-99',
          isRead: false,
          readAt: null,
          createdAt: new Date().toISOString(),
        })
      );
    });
    expect(screen.getByTestId('notification-unread-badge').textContent).toBe('2');
  });

  it('allows staff to review order change requests with rejection note validation and approval', async () => {
    let decided = false;
    const nowIso = new Date().toISOString();
    const pendingReq: OrderChangeRequestRecord = {
      id: 'req-1',
      requestNumber: 'REQ-001',
      orderId: 'ord-1',
      orderNumber: 'ORD-101',
      tableId: 't-1',
      tableNumber: 'T1',
      customerSessionId: 'cs-1',
      customerName: 'Sita',
      requestType: 'CANCEL',
      status: 'PENDING',
      reason: 'Need to leave early',
      previousSnapshot: {
        status: 'PREPARING',
        subtotal: 400,
        discountAmount: 0,
        vatAmount: 52,
        serviceChargeAmount: 40,
        totalAmount: 492,
        items: [
          {
            id: 'oi-1',
            menuItemId: 'm-1',
            itemNameEn: 'Veg Momo',
            itemNameNe: 'भेज म:म',
            sizeName: null,
            spiceLevel: null,
            unitPrice: 200,
            addonsTotal: 0,
            quantity: 2,
            lineTotal: 400,
            specialInstructions: '',
            addons: [],
          },
        ],
      },
      proposedSnapshot: {
        status: 'CANCELLED',
        subtotal: 0,
        discountAmount: 0,
        vatAmount: 0,
        serviceChargeAmount: 0,
        totalAmount: 0,
        items: [],
      },
      resultingSnapshot: null,
      orderStatus: 'PREPARING',
      billId: null,
      billStatus: null,
      reviewedByStaffId: null,
      reviewedByStaffName: null,
      reviewedByRole: null,
      reviewNote: '',
      reviewedAt: null,
      financialAdjustmentId: null,
      financialAdjustment: null,
      orderVersionAtRequest: 1,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/staff/order-requests/req-1/decide')) {
        decided = true;
        return new Response(
          JSON.stringify({ request: { ...pendingReq, status: 'APPROVED', version: 2 } }),
          { status: 200 }
        );
      }
      if (url.includes('/api/staff/order-requests')) {
        return new Response(JSON.stringify({ requests: decided ? [] : [pendingReq] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(
      <I18nProvider>
        <OrderRequestsPanel />
      </I18nProvider>
    );

    const card = await screen.findByTestId('staff-request-card-ORD-101');
    expect(card.textContent).toContain('Need to leave early');

    // Clicking Reject then Confirm Reject without a note blocks submission
    fireEvent.click(screen.getByTestId('reject-request-btn-ORD-101'));
    fireEvent.click(screen.getByTestId('confirm-reject-request-ORD-101'));
    expect(screen.getByText(/rejection reason/i)).toBeTruthy();

    // Cancel reject drawer and Approve
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByTestId('approve-request-btn-ORD-101'));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/staff/order-requests/req-1/decide'),
        expect.objectContaining({ method: 'POST' })
      );
    });
  });

  it('allows customer to open OrderChangeRequestModal, submit a request, and display pending status badge', async () => {
    const nowIso = new Date().toISOString();
    const sampleOrder: CustomerOrder = {
      id: 'ord-1',
      orderNumber: 'ORD-202',
      tableId: 't-2',
      tableNumber: 'T2',
      customerSessionId: 'cs-2',
      customerName: 'Aarav',
      customerPhone: '9841000001',
      status: 'ACCEPTED',
      isPaid: false,
      subtotal: 400,
      discountAmount: 0,
      vatAmount: 52,
      serviceChargeAmount: 40,
      totalAmount: 492,
      version: 1,
      rejectionReason: null,
      items: [
        {
          id: 'oi-1',
          menuItemId: 'm-1',
          itemNameEn: 'Chicken Momo',
          itemNameNe: 'चिकेन म:म',
          sizeName: null,
          spiceLevel: null,
          unitPrice: 200,
          addonsTotal: 0,
          quantity: 2,
          lineTotal: 400,
          specialInstructions: '',
          addons: [],
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      acceptedAt: nowIso,
      preparingAt: null,
      readyAt: null,
      servedAt: null,
      completedAt: null,
    };
    const sampleMenu: MenuItem[] = [
      {
        id: 'm-1',
        categoryId: 'c-1',
        nameEn: 'Chicken Momo',
        nameNe: 'चिकेन म:म',
        descriptionEn: '',
        descriptionNe: '',
        basePrice: 200,
        imageUrl: null,
        prepTimeMinutes: 15,
        spiceEnabled: false,
        allowedSpiceLevels: [],
        isAvailable: true,
        isActive: true,
        sortOrder: 1,
        sizes: [],
        addons: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/public/orders/ord-1/requests')) {
        return new Response(
          JSON.stringify({
            request: {
              id: 'req-cust-1',
              requestNumber: 'REQ-202',
              orderId: 'ord-1',
              orderNumber: 'ORD-202',
              tableId: 't-2',
              tableNumber: 'T2',
              customerSessionId: 'cs-2',
              customerName: 'Aarav',
              requestType: 'MODIFY',
              status: 'PENDING',
              reason: 'Change to 3 plates',
              previousSnapshot: {
                status: 'ACCEPTED',
                subtotal: 400,
                discountAmount: 0,
                vatAmount: 52,
                serviceChargeAmount: 40,
                totalAmount: 492,
                items: [],
              },
              proposedSnapshot: {
                status: 'ACCEPTED',
                subtotal: 600,
                discountAmount: 0,
                vatAmount: 78,
                serviceChargeAmount: 60,
                totalAmount: 738,
                items: [],
              },
              resultingSnapshot: null,
              orderStatus: 'ACCEPTED',
              billId: null,
              billStatus: null,
              reviewedByStaffId: null,
              reviewedByStaffName: null,
              reviewedByRole: null,
              reviewNote: '',
              reviewedAt: null,
              financialAdjustmentId: null,
              financialAdjustment: null,
              orderVersionAtRequest: 1,
              version: 1,
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          }),
          { status: 201 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    function Harness() {
      const [modalOrder, setModalOrder] = useState<CustomerOrder | null>(null);
      const [reqs, setReqs] = useState<OrderChangeRequestRecord[]>([]);
      return (
        <>
          <OrderTrackingPanel
            orders={[sampleOrder]}
            bills={[]}
            orderRequests={reqs}
            onRequestChange={(o) => setModalOrder(o)}
          />
          {modalOrder && (
            <OrderChangeRequestModal
              order={modalOrder}
              menuItems={sampleMenu}
              customerSessionToken="token-2"
              onClose={() => setModalOrder(null)}
              onSubmitted={(r) => {
                setReqs([r]);
                setModalOrder(null);
              }}
            />
          )}
        </>
      );
    }

    render(
      <I18nProvider>
        <Harness />
      </I18nProvider>
    );

    fireEvent.click(screen.getByTestId('request-change-btn-ORD-202'));
    await screen.findByTestId('order-change-request-modal');
    fireEvent.click(screen.getByTestId('request-type-modify'));
    fireEvent.change(screen.getByTestId('order-request-reason-input'), {
      target: { value: 'Change to 3 plates' },
    });
    fireEvent.click(screen.getByTestId('submit-order-request-btn'));

    const statusBox = await screen.findByTestId('order-request-status-ORD-202');
    expect(statusBox.textContent).toContain('REQ-202');
    expect(statusBox.textContent).toContain('Change Request Pending');
  });
});
