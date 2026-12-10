import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AuthProvider } from '../context/AuthContext';
import { AppRoutes } from '../App';

describe('Phase 2 Owner / Admin Dashboard & Customer QR Shell', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/public/restaurant')) {
        return new Response(
          JSON.stringify({
            id: 'default',
            restaurantName: 'Everest Dining',
            logoUrl: null,
            phone: '+977-1-5550100',
            whatsapp: '',
            email: '',
            address: 'Thamel, Kathmandu',
            vatPercent: 13,
            serviceChargeEnabled: true,
            serviceChargePercent: 10,
            defaultLanguage: 'en',
            receiptHeader: '',
            receiptFooter: 'Thank you!',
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
              fullName: 'Primary Owner',
              role: 'OWNER',
              isPrimaryOwner: true,
              isActive: true,
              preferredLanguage: 'en',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            activeChef: null,
            permissions: ['restaurant.settings.read', 'restaurant.settings.write', 'staff.read', 'staff.manage', 'tables.read', 'tables.manage', 'audit.read'],
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/overview')) {
        return new Response(
          JSON.stringify({
            totalOrders: 12,
            activeOrders: 3,
            completedOrders: 9,
            occupiedTables: 2,
            availableTables: 5,
            mergedTables: 0,
            totalActiveTables: 7,
            todayRevenue: 4500,
            pendingPayments: 800,
            receivedPayments: 9200,
            lowStockIngredients: 1,
            averageRating: 4.8,
            totalReviews: 14,
            activeStaffCount: 5,
            totalStaffCount: 6,
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/audit-logs')) {
        return new Response(JSON.stringify({ logs: [] }), { status: 200 });
      }
      if (url.includes('/api/admin/settings')) {
        return new Response(
          JSON.stringify({
            id: 'default',
            restaurantName: 'Everest Dining',
            logoUrl: null,
            phone: '+977-1-5550100',
            whatsapp: '',
            email: '',
            address: 'Thamel, Kathmandu',
            vatPercent: 13,
            serviceChargeEnabled: true,
            serviceChargePercent: 10,
            defaultLanguage: 'en',
            receiptHeader: '',
            receiptFooter: 'Thank you!',
            updatedAt: new Date().toISOString(),
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/staff')) {
        return new Response(
          JSON.stringify({
            staff: [
              {
                id: 'owner-1',
                username: 'owner',
                fullName: 'Primary Owner',
                role: 'OWNER',
                isPrimaryOwner: true,
                isActive: true,
                preferredLanguage: 'en',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/admin/tables')) {
        return new Response(
          JSON.stringify({
            tables: [
              {
                id: 'tbl-1',
                tableNumber: '1',
                label: 'Garden',
                capacity: 4,
                status: 'AVAILABLE',
                mergedIntoTableId: null,
                mergedIntoTableNumber: null,
                mergedChildren: [],
                assignedWaiterId: null,
                isActive: true,
                version: 1,
                qrToken: 'tbl_securetoken_1234567890',
                qrVersion: 1,
                qrRotatedAt: new Date().toISOString(),
                activeOrderCount: 0,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/tables/resolve/')) {
        return new Response(
          JSON.stringify({
            tableId: 'tbl-1',
            tableNumber: '1',
            label: 'Garden',
            capacity: 4,
            status: 'AVAILABLE',
            effectiveTableId: 'tbl-1',
            effectiveTableNumber: '1',
            mergedIntoTableNumber: null,
            restaurant: { restaurantName: 'Everest Dining' },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/menu')) {
        return new Response(
          JSON.stringify({
            categories: [],
            items: [],
            billingConfig: { vatPercent: 13, serviceChargeEnabled: false, serviceChargePercent: 10 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/customer-sessions')) {
        return new Response(
          JSON.stringify({
            sessionToken: 'cust_token_1234567890abcdef',
            session: {
              id: 'cs-1',
              tableId: 'tbl-1',
              tableNumber: '1',
              effectiveTableId: 'tbl-1',
              effectiveTableNumber: '1',
              customerName: '',
              customerPhone: '',
              language: 'en',
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/public/orders')) {
        return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
  });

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

  it('renders Owner dashboard overview KPIs and navigates between Settings, Staff, and Tables', async () => {
    renderAt('/admin');

    expect(await screen.findByText('Rs. 4500.00')).toBeInTheDocument();
    expect(screen.getByText('2 / 7')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('admin-nav-settings'));
    expect(await screen.findByTestId('settings-name')).toHaveValue('Everest Dining');

    fireEvent.click(screen.getByTestId('admin-nav-staff'));
    expect(await screen.findByTestId('staff-card-owner')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('admin-nav-tables'));
    expect(await screen.findByTestId('table-card-1')).toBeInTheDocument();
  });

  it('resolves valid QR token on customer table route', async () => {
    renderAt('/t/tbl_securetoken_1234567890');
    expect((await screen.findAllByText('Table 1')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Everest Dining').length).toBeGreaterThanOrEqual(1);
  });
});
