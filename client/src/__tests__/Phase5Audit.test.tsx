import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReceiptDocument } from '@rms/shared';
import { I18nProvider } from '../context/I18nContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AuthProvider } from '../context/AuthContext';
import { AppRoutes } from '../App';
import { buildReceiptPdfDoc } from '../lib/receiptPdf';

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

describe('Phase 5 Final Audit — Customer Popup Isolation & Combined PDF Receipt Content', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const k of Object.keys(socketHandlers)) delete socketHandlers[k];
  });

  it('triggers payment popup ONLY for the current customer own READY order and ignores other customers READY orders', async () => {
    const orderA = {
      id: 'ord-t5-a',
      orderNumber: 'ORD-T5-A',
      tableId: 'tbl-5',
      tableNumber: 'T5',
      customerSessionId: 'cs-alice',
      customerName: 'Alice',
      customerPhone: '9841111111',
      status: 'PREPARING',
      rejectionReason: null,
      subtotal: 680,
      discountAmount: 0,
      vatAmount: 97.24,
      serviceChargeAmount: 68,
      totalAmount: 845.24,
      version: 1,
      items: [
        {
          id: 'oi-a',
          menuItemId: 'momo-1',
          itemNameEn: 'Steamed Buff Momo',
          itemNameNe: '',
          sizeName: 'Large',
          spiceLevel: 'HOT',
          addons: [{ id: 'ad-1', groupNameEn: 'Extras', nameEn: 'Extra Chutney', price: 40, nameNe: '' }],
          specialInstructions: '',
          quantity: 2,
          unitPrice: 300,
          addonsTotal: 40,
          lineTotal: 680,
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      acceptedAt: new Date().toISOString(),
      preparingAt: new Date().toISOString(),
      readyAt: null,
      servedAt: null,
      completedAt: null,
    };

    const billA = {
      id: 'bill-t5-a',
      billNumber: 'BILL-T5-001',
      billType: 'INDIVIDUAL',
      tableId: 'tbl-5',
      tableNumber: 'T5',
      customerSessionId: 'cs-alice',
      customerName: 'Alice',
      orderIds: ['ord-t5-a'],
      orderNumbers: ['ORD-T5-A'],
      orders: [orderA],
      subtotal: 680,
      discountAmount: 0,
      vatPercent: 13,
      vatAmount: 97.24,
      serviceChargePercent: 10,
      serviceChargeAmount: 68,
      totalAmount: 845.24,
      paidAmount: 0,
      remainingAmount: 845.24,
      status: 'UNPAID',
      discounts: [],
      payments: [],
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/public/restaurant')) {
        return new Response(
          JSON.stringify({
            id: 'default',
            restaurantName: 'Himalayan Heritage Kitchen',
            logoUrl: null,
            phone: '+977-1-5550101',
            whatsapp: '',
            email: '',
            address: 'Lalitpur',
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
            label: 'Courtyard VIP',
            capacity: 6,
            status: 'OCCUPIED',
            effectiveTableId: 'tbl-5',
            effectiveTableNumber: 'T5',
            mergedIntoTableNumber: null,
            restaurant: { restaurantName: 'Himalayan Heritage Kitchen' },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/menu')) {
        return new Response(
          JSON.stringify({
            categories: [],
            items: [],
            billingConfig: { vatPercent: 13, serviceChargeEnabled: true, serviceChargePercent: 10 },
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/payment-methods')) {
        return new Response(JSON.stringify({ methods: [] }), { status: 200 });
      }
      if (url.includes('/api/public/customer-sessions')) {
        return new Response(
          JSON.stringify({
            sessionToken: 'tok-alice-1234567890',
            session: {
              id: 'cs-alice',
              tableId: 'tbl-5',
              tableNumber: 'T5',
              effectiveTableId: 'tbl-5',
              effectiveTableNumber: 'T5',
              customerName: 'Alice',
              customerPhone: '9841111111',
              language: 'en',
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/public/orders')) {
        return new Response(JSON.stringify({ orders: [orderA] }), { status: 200 });
      }
      if (url.includes('/api/public/bills/individual')) {
        return new Response(JSON.stringify({ bill: billA, duplicate: false }), { status: 201 });
      }
      if (url.includes('/api/public/bills')) {
        return new Response(JSON.stringify({ bills: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(
      <MemoryRouter initialEntries={['/t/tbl_t5_audit']}>
        <I18nProvider>
          <NetworkProvider>
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          </NetworkProvider>
        </I18nProvider>
      </MemoryRouter>
    );

    expect((await screen.findAllByText('Table T5')).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId('customer-payment-modal')).toBeNull();

    // Another guest (Bob) order at Table T5 becomes READY -> Alice's popup must NOT open
    await act(async () => {
      for (const h of socketHandlers['order:updated'] ?? []) {
        h({
          ...orderA,
          id: 'ord-t5-bob',
          orderNumber: 'ORD-T5-BOB',
          customerSessionId: 'cs-bob',
          customerName: 'Bob',
          status: 'READY',
        });
      }
    });
    expect(screen.queryByTestId('customer-payment-modal')).toBeNull();

    // Now Alice's own order becomes READY -> Alice's payment modal MUST open for ORD-T5-A
    await act(async () => {
      for (const h of socketHandlers['order:updated'] ?? []) {
        h({ ...orderA, status: 'READY' });
      }
    });

    const modal = await screen.findByTestId('customer-payment-modal');
    expect(modal).toBeTruthy();
    expect(modal.textContent).toContain('Rs. 845.24');
  });

  it('generates a combined Table T5 PDF receipt containing receipt #, both customers items, discount, SC, VAT, and final total', () => {
    const combinedReceipt: ReceiptDocument = {
      receiptNumber: 'RCP-20261207-001-T5OK',
      issuedAt: '2026-12-07T07:00:00.000Z',
      restaurant: {
        name: 'Himalayan Heritage Kitchen',
        logoUrl: null,
        phone: '+977-1-5550101',
        whatsapp: '+977-9800000005',
        email: 'audit@heritage.example',
        address: 'Jhamsikhel, Lalitpur',
        receiptHeader: 'Authentic Nepalese Cuisine',
        receiptFooter: 'Dhanyabad!',
      },
      billNumber: 'BILL-20261207-001-T5AB',
      billType: 'COMBINED_TABLE',
      tableNumber: 'T5',
      customerName: 'Alice T5, Bob T5',
      orderNumbers: ['ORD-T5-A', 'ORD-T5-B'],
      items: [
        {
          id: 'oi-a',
          menuItemId: 'momo-1',
          itemNameEn: 'Steamed Buff Momo',
          itemNameNe: '',
          sizeName: 'Large',
          spiceLevel: 'HOT',
          addons: [{ id: 'ad-1', groupNameEn: 'Extras', nameEn: 'Extra Chutney', nameNe: '', price: 40 }],
          specialInstructions: '',
          quantity: 2,
          unitPrice: 300,
          addonsTotal: 40,
          lineTotal: 680,
        },
        {
          id: 'oi-b',
          menuItemId: 'thukpa-1',
          itemNameEn: 'Chicken Thukpa',
          itemNameNe: '',
          sizeName: 'Full',
          spiceLevel: null,
          addons: [{ id: 'ad-2', groupNameEn: 'Extras', nameEn: 'Extra Egg', nameNe: '', price: 50 }],
          specialInstructions: '',
          quantity: 1,
          unitPrice: 310,
          addonsTotal: 50,
          lineTotal: 360,
        },
      ],
      subtotal: 1040,
      discountAmount: 40,
      serviceChargePercent: 10,
      serviceChargeAmount: 100,
      vatPercent: 13,
      vatAmount: 143,
      totalAmount: 1243,
      paidAmount: 1243,
      paymentMethod: 'ESEWA',
      paymentStatus: 'VERIFIED',
      transactionReference: 'ESW-T5-ALICE-01',
    };

    const doc = buildReceiptPdfDoc(combinedReceipt);
    const pages = (doc.internal as unknown as { pages: string[][] }).pages;
    const rawPageContent = pages[1]
      .join('\n')
      .replaceAll('\\(', '(')
      .replaceAll('\\)', ')');

    expect(rawPageContent).toContain('RCP-20261207-001-T5OK');
    expect(rawPageContent).toContain('Table: T5 (COMBINED_TABLE)');
    expect(rawPageContent).toContain('Steamed Buff Momo (Large)');
    expect(rawPageContent).toContain('Chicken Thukpa (Full)');
    expect(rawPageContent).toContain('Rs. 340.00');
    expect(rawPageContent).toContain('Rs. 680.00');
    expect(rawPageContent).toContain('Rs. 360.00');
    expect(rawPageContent).toContain('Rs. 1040.00');
    expect(rawPageContent).toContain('-Rs. 40.00');
    expect(rawPageContent).toContain('Service Charge (10%)');
    expect(rawPageContent).toContain('Rs. 100.00');
    expect(rawPageContent).toContain('VAT (13%)');
    expect(rawPageContent).toContain('Rs. 143.00');
    expect(rawPageContent).toContain('Rs. 1243.00');
  });
});
