import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AuthProvider } from '../context/AuthContext';
import { AppRoutes } from '../App';

vi.mock('socket.io-client', () => ({
  io: () => ({
    on: vi.fn(),
    disconnect: vi.fn(),
  }),
}));

describe('Phase 4 Kitchen Kanban & Waiter Mobile Dashboard UI', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  function mockFetchFor(role: 'CHEF' | 'WAITER') {
    const sampleOrder = {
      id: 'ord-1',
      orderNumber: 'ORD-20261206-001-AAAA',
      tableId: 'tbl-1',
      tableNumber: 'T1',
      customerSessionId: 'cs-1',
      customerName: 'Aarav',
      customerPhone: '9841000001',
      status: role === 'CHEF' ? 'NEW' : 'READY',
      rejectionReason: null,
      subtotal: 400,
      discountAmount: 0,
      vatAmount: 52,
      serviceChargeAmount: 0,
      totalAmount: 452,
      version: 1,
      priorityRank: 2,
      assignedChefId: null,
      assignedChefName: null,
      placedByStaffId: null,
      placedByStaffName: null,
      servedByStaffId: null,
      servedByStaffName: null,
      rejectedByStaffId: null,
      rejectedAt: null,
      items: [
        {
          id: 'oi-1',
          menuItemId: 'item-1',
          itemNameEn: 'Chicken Momo',
          itemNameNe: '',
          sizeName: 'Large',
          spiceLevel: 'HOT',
          addons: [{ id: 'ad-1', groupNameEn: 'Extras', nameEn: 'Extra Cheese', nameNe: '', price: 50 }],
          specialInstructions: 'No cilantro please',
          quantity: 1,
          unitPrice: 350,
          addonsTotal: 50,
          lineTotal: 400,
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      acceptedAt: null,
      preparingAt: null,
      readyAt: role === 'WAITER' ? new Date().toISOString() : null,
      servedAt: null,
      completedAt: null,
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/public/restaurant')) {
        return new Response(
          JSON.stringify({
            id: 'default',
            restaurantName: 'Himalayan Bistro',
            logoUrl: null,
            phone: '',
            whatsapp: '',
            email: '',
            address: '',
            vatPercent: 13,
            serviceChargeEnabled: false,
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
              id: role === 'CHEF' ? 'chef-1' : 'waiter-1',
              username: role === 'CHEF' ? 'kitchen' : 'waiter1',
              fullName: role === 'CHEF' ? 'Chef Suman' : 'Waiter Ram',
              role,
              isPrimaryOwner: false,
              isActive: true,
              preferredLanguage: 'en',
              createdAt: '',
              updatedAt: '',
            },
            activeChef:
              role === 'CHEF'
                ? {
                    id: 'chef-1',
                    username: 'kitchen',
                    fullName: 'Chef Suman',
                    role: 'CHEF',
                    isPrimaryOwner: false,
                    isActive: true,
                    preferredLanguage: 'en',
                    createdAt: '',
                    updatedAt: '',
                  }
                : null,
            permissions: [],
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/auth/kitchen/chefs')) {
        return new Response(
          JSON.stringify({
            chefs: [
              {
                id: 'chef-1',
                username: 'kitchen',
                fullName: 'Chef Suman',
                role: 'CHEF',
                isPrimaryOwner: false,
                isActive: true,
                preferredLanguage: 'en',
                createdAt: '',
                updatedAt: '',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/kitchen/orders') && url.endsWith('/transition')) {
        return new Response(
          JSON.stringify({ order: { ...sampleOrder, status: 'ACCEPTED', assignedChefId: 'chef-1', assignedChefName: 'Chef Suman', version: 2 } }),
          { status: 200 }
        );
      }
      if (url.includes('/api/kitchen/orders')) {
        return new Response(JSON.stringify({ orders: [sampleOrder] }), { status: 200 });
      }
      if (url.includes('/api/waiter/overview')) {
        return new Response(
          JSON.stringify({
            activeTablesCount: 4,
            availableTablesCount: 3,
            occupiedTablesCount: 1,
            readyOrdersCount: 1,
            activeOrdersCount: 1,
            recentlyServedCount: 0,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/waiter/orders') && url.endsWith('/serve')) {
        return new Response(
          JSON.stringify({
            order: {
              ...sampleOrder,
              status: 'SERVED',
              servedByStaffId: 'waiter-1',
              servedByStaffName: 'Waiter Ram',
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/waiter/orders')) {
        return new Response(JSON.stringify({ orders: [sampleOrder] }), { status: 200 });
      }
      if (url.includes('/api/waiter/tables')) {
        return new Response(
          JSON.stringify({
            tables: [
              {
                id: 'tbl-1',
                tableNumber: 'T1',
                label: 'Hall',
                capacity: 4,
                status: 'OCCUPIED',
                mergedIntoTableId: null,
                mergedIntoTableNumber: null,
                assignedWaiterId: null,
                assignedWaiterName: null,
                activeOrderCount: 1,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/waiter/menu')) {
        return new Response(
          JSON.stringify({
            categories: [],
            items: [],
            billingConfig: { vatPercent: 13, serviceChargeEnabled: false, serviceChargePercent: 10 },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
  }

  function renderAt(path: string) {
    return render(
      <I18nProvider>
        <NetworkProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={[path]}>
              <AppRoutes />
            </MemoryRouter>
          </AuthProvider>
        </NetworkProvider>
      </I18nProvider>
    );
  }

  it('renders 5-column Kitchen Kanban board with special note and advances order manually', async () => {
    mockFetchFor('CHEF');
    renderAt('/kitchen');

    expect(await screen.findByTestId('kanban-col-NEW')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-col-ACCEPTED')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-col-PREPARING')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-col-READY')).toBeInTheDocument();
    expect(screen.getByTestId('kanban-col-COMPLETED')).toBeInTheDocument();

    expect(await screen.findByTestId('kitchen-card-ORD-20261206-001-AAAA')).toBeInTheDocument();
    expect(screen.getByText(/No cilantro please/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('accept-order-ORD-20261206-001-AAAA'));
    expect(await screen.findByTestId('prepare-order-ORD-20261206-001-AAAA')).toBeInTheDocument();
  });

  it('renders mobile-first Waiter dashboard with Ready-to-Serve order and Mark Served action', async () => {
    mockFetchFor('WAITER');
    renderAt('/waiter');

    expect(await screen.findByTestId('waiter-ready-alert')).toBeInTheDocument();
    expect(await screen.findByTestId('serve-order-btn-ORD-20261206-001-AAAA')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('serve-order-btn-ORD-20261206-001-AAAA'));
    expect(await screen.findByText(/marked as served/i)).toBeInTheDocument();
  });
});
