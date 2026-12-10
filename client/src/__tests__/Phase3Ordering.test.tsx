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

describe('Phase 3 Customer QR Ordering & Menu UI', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/public/restaurant')) {
        return new Response(
          JSON.stringify({
            id: 'default',
            restaurantName: 'Himalayan Heritage',
            logoUrl: null,
            phone: '',
            whatsapp: '',
            email: '',
            address: '',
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
        return new Response(JSON.stringify({ error: 'Not authenticated' }), { status: 401 });
      }
      if (url.includes('/api/public/tables/resolve/')) {
        return new Response(
          JSON.stringify({
            tableId: 'tbl-5',
            tableNumber: 'T5',
            label: 'Patio',
            capacity: 4,
            status: 'AVAILABLE',
            effectiveTableId: 'tbl-5',
            effectiveTableNumber: 'T5',
            mergedIntoTableNumber: null,
            restaurant: { restaurantName: 'Himalayan Heritage' },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/menu')) {
        return new Response(
          JSON.stringify({
            categories: [
              {
                id: 'cat-1',
                nameEn: 'Momos',
                nameNe: 'म:म:',
                descriptionEn: '',
                descriptionNe: '',
                imageUrl: null,
                sortOrder: 0,
                isActive: true,
                createdAt: '',
                updatedAt: '',
              },
            ],
            items: [
              {
                id: 'item-1',
                categoryId: 'cat-1',
                nameEn: 'Chicken Momo',
                nameNe: 'चिकन म:म:',
                descriptionEn: 'Juicy dumplings',
                descriptionNe: '',
                basePrice: 200,
                imageUrl: null,
                prepTimeMinutes: 15,
                spiceEnabled: true,
                allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
                isAvailable: true,
                isActive: true,
                sortOrder: 0,
                sizes: [
                  { id: 'sz-reg', menuItemId: 'item-1', nameEn: 'Regular', nameNe: '', priceDelta: 0, isDefault: true },
                  { id: 'sz-lg', menuItemId: 'item-1', nameEn: 'Large', nameNe: '', priceDelta: 100, isDefault: false },
                ],
                addons: [
                  { id: 'ad-1', menuItemId: 'item-1', groupNameEn: 'Extras', groupNameNe: '', nameEn: 'Extra Cheese', nameNe: '', price: 50, isAvailable: true },
                ],
                createdAt: '',
                updatedAt: '',
              },
              {
                id: 'item-2',
                categoryId: 'cat-1',
                nameEn: 'Sold Out Curry',
                nameNe: '',
                descriptionEn: '',
                descriptionNe: '',
                basePrice: 300,
                imageUrl: null,
                prepTimeMinutes: 20,
                spiceEnabled: false,
                allowedSpiceLevels: [],
                isAvailable: false,
                isActive: true,
                sortOrder: 1,
                sizes: [],
                addons: [],
                createdAt: '',
                updatedAt: '',
              },
            ],
            billingConfig: { vatPercent: 13, serviceChargeEnabled: true, serviceChargePercent: 10 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/customer-sessions')) {
        return new Response(
          JSON.stringify({
            sessionToken: 'cust_sess_token_1234567890abcdef',
            session: {
              id: 'cs-1',
              tableId: 'tbl-5',
              tableNumber: 'T5',
              effectiveTableId: 'tbl-5',
              effectiveTableNumber: 'T5',
              customerName: '',
              customerPhone: '',
              language: 'en',
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      }
      if (url.endsWith('/api/public/orders') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            duplicate: false,
            order: {
              id: 'ord-1',
              orderNumber: 'ORD-20261206-001-ABCD',
              tableId: 'tbl-5',
              tableNumber: 'T5',
              customerSessionId: 'cs-1',
              customerName: 'Sita Sharma',
              customerPhone: '9841000111',
              status: 'NEW',
              rejectionReason: null,
              subtotal: 350,
              discountAmount: 0,
              vatAmount: 50.05,
              serviceChargeAmount: 35,
              totalAmount: 435.05,
              version: 1,
              items: [
                {
                  id: 'oi-1',
                  menuItemId: 'item-1',
                  itemNameEn: 'Chicken Momo',
                  itemNameNe: '',
                  sizeName: 'Large',
                  spiceLevel: 'HOT',
                  addons: [{ id: 'ad-1', groupNameEn: 'Extras', nameEn: 'Extra Cheese', nameNe: '', price: 50 }],
                  specialInstructions: '',
                  quantity: 1,
                  unitPrice: 300,
                  addonsTotal: 50,
                  lineTotal: 350,
                },
              ],
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              acceptedAt: null,
              preparingAt: null,
              readyAt: null,
              servedAt: null,
              completedAt: null,
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/public/orders')) {
        return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      }
      if (url.includes('/api/public/payment-methods')) {
        return new Response(JSON.stringify({ methods: [] }), { status: 200 });
      }
      if (url.includes('/api/public/bills')) {
        return new Response(JSON.stringify({ bills: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });
  });

  it('displays table menu immediately, blocks unavailable items, customizes dish, and places tracked order', async () => {
    render(
      <I18nProvider>
        <NetworkProvider>
          <AuthProvider>
            <MemoryRouter initialEntries={['/t/tbl_valid_qr_token_123456']}>
              <AppRoutes />
            </MemoryRouter>
          </AuthProvider>
        </NetworkProvider>
      </I18nProvider>
    );

    expect(await screen.findByText('Chicken Momo')).toBeInTheDocument();
    expect(screen.getAllByText('Table T5').length).toBeGreaterThanOrEqual(1);

    // Unavailable item button is disabled
    expect(screen.getByTestId('add-dish-item-2')).toBeDisabled();

    // Search filters menu
    fireEvent.change(screen.getByTestId('customer-menu-search'), { target: { value: 'Momo' } });
    expect(screen.queryByText('Sold Out Curry')).not.toBeInTheDocument();

    // Open customization modal
    fireEvent.click(screen.getByTestId('add-dish-item-1'));
    fireEvent.click(screen.getByText('Large'));
    fireEvent.click(screen.getByText('Hot'));
    fireEvent.click(screen.getByText('Extra Cheese'));
    fireEvent.click(screen.getByTestId('confirm-add-to-cart'));

    // Open cart & verify calculated payable total: 350 + 35 (10% SC) + 50.05 (13% VAT) = 435.05
    fireEvent.click(screen.getByTestId('open-cart-btn'));
    expect(screen.getByTestId('cart-payable-total')).toHaveTextContent('Rs. 435.05');

    fireEvent.change(screen.getByTestId('guest-name-input'), { target: { value: 'Sita Sharma' } });
    fireEvent.change(screen.getByTestId('guest-phone-input'), { target: { value: '9841000111' } });
    fireEvent.click(screen.getByTestId('place-order-submit'));

    // Automatically navigates to order tracking
    expect(await screen.findByTestId('tracked-order-ORD-20261206-001-ABCD')).toBeInTheDocument();
  });
});
