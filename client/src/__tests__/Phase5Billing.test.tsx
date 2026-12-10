import { fireEvent, render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

describe('Phase 5 READY Payment Popup, Manual Payment Submission & PDF Receipt', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const k of Object.keys(socketHandlers)) delete socketHandlers[k];
  });

  it('does NOT open payment popup on ACCEPTED/PREPARING, opens ONLY on READY, submits eSewa for verification, and builds PDF receipt', async () => {
    const orderBase = {
      id: 'ord-50',
      orderNumber: 'ORD-20261206-050-ABCD',
      tableId: 'tbl-2',
      tableNumber: 'T2',
      customerSessionId: 'cs-50',
      customerName: 'Maya',
      customerPhone: '9841000050',
      status: 'NEW',
      rejectionReason: null,
      subtotal: 200,
      discountAmount: 0,
      vatAmount: 26,
      serviceChargeAmount: 0,
      totalAmount: 226,
      version: 1,
      items: [
        {
          id: 'oi-1',
          menuItemId: 'item-1',
          itemNameEn: 'Buff Momo',
          itemNameNe: '',
          sizeName: 'Regular',
          spiceLevel: null,
          addons: [],
          specialInstructions: '',
          quantity: 1,
          unitPrice: 200,
          addonsTotal: 0,
          lineTotal: 200,
        },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      acceptedAt: null,
      preparingAt: null,
      readyAt: null,
      servedAt: null,
      completedAt: null,
    };

    const billBase = {
      id: 'bill-50',
      billNumber: 'BILL-20261206-001-XXXX',
      billType: 'INDIVIDUAL',
      tableId: 'tbl-2',
      tableNumber: 'T2',
      customerSessionId: 'cs-50',
      customerName: 'Maya',
      orderIds: ['ord-50'],
      orderNumbers: ['ORD-20261206-050-ABCD'],
      orders: [orderBase],
      subtotal: 200,
      discountAmount: 0,
      vatPercent: 13,
      vatAmount: 26,
      serviceChargePercent: 0,
      serviceChargeAmount: 0,
      totalAmount: 226,
      paidAmount: 0,
      remainingAmount: 226,
      status: 'UNPAID',
      discounts: [],
      payments: [],
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/api/public/restaurant')) {
        return new Response(
          JSON.stringify({
            id: 'default',
            restaurantName: 'Royal Durbar',
            logoUrl: null,
            phone: '9800000000',
            whatsapp: '',
            email: '',
            address: 'Kathmandu',
            vatPercent: 13,
            serviceChargeEnabled: false,
            serviceChargePercent: 10,
            defaultLanguage: 'en',
            receiptHeader: '',
            receiptFooter: 'Thanks',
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
            tableId: 'tbl-2',
            tableNumber: 'T2',
            label: 'Balcony',
            capacity: 4,
            status: 'OCCUPIED',
            effectiveTableId: 'tbl-2',
            effectiveTableNumber: 'T2',
            mergedIntoTableNumber: null,
            restaurant: { restaurantName: 'Royal Durbar' },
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
      if (url.includes('/api/public/payment-methods')) {
        return new Response(
          JSON.stringify({
            methods: [
              {
                method: 'ESEWA',
                isEnabled: true,
                displayNameEn: 'eSewa',
                displayNameNe: 'eSewa',
                accountName: 'Royal Durbar',
                accountNumber: '9800000009',
                bankName: '',
                qrImageUrl: null,
                instructionsEn: 'Pay via eSewa',
                instructionsNe: '',
                updatedAt: '',
              },
              {
                method: 'CASH',
                isEnabled: true,
                displayNameEn: 'Cash',
                displayNameNe: 'नगद',
                accountName: '',
                accountNumber: '',
                bankName: '',
                qrImageUrl: null,
                instructionsEn: 'Pay cash',
                instructionsNe: '',
                updatedAt: '',
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/public/customer-sessions')) {
        return new Response(
          JSON.stringify({
            sessionToken: 'cust_sess_token_1234567890abcdef',
            session: {
              id: 'cs-50',
              tableId: 'tbl-2',
              tableNumber: 'T2',
              effectiveTableId: 'tbl-2',
              effectiveTableNumber: 'T2',
              customerName: 'Maya',
              customerPhone: '9841000050',
              language: 'en',
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/public/orders')) {
        return new Response(JSON.stringify({ orders: [orderBase] }), { status: 200 });
      }
      if (url.includes('/api/public/bills/individual') && init?.method === 'POST') {
        return new Response(JSON.stringify({ bill: billBase, duplicate: false }), { status: 201 });
      }
      if (url.includes('/api/public/bills')) {
        return new Response(JSON.stringify({ bills: [] }), { status: 200 });
      }
      if (url.includes('/api/public/payments') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            duplicate: false,
            bill: {
              ...billBase,
              payments: [
                {
                  id: 'pay-50',
                  paymentNumber: 'PAY-20261206-001',
                  billId: 'bill-50',
                  method: 'ESEWA',
                  amount: 226,
                  status: 'SUBMITTED_FOR_VERIFICATION',
                  transactionReference: 'ESW-12345',
                  evidenceImageUrl: null,
                  submittedByCustomerName: 'Maya',
                  verifiedByStaffId: null,
                  verificationNote: '',
                  verifiedAt: null,
                  version: 1,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                },
              ],
            },
          }),
          { status: 201 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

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

    expect((await screen.findAllByText('Table T2')).length).toBeGreaterThanOrEqual(1);

    // Emit ACCEPTED and PREPARING -> payment popup MUST NOT appear
    await act(async () => {
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'ACCEPTED' }));
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'PREPARING' }));
    });
    expect(screen.queryByTestId('customer-payment-modal')).not.toBeInTheDocument();

    // Emit READY -> payment popup MUST appear automatically!
    await act(async () => {
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'READY' }));
    });

    expect(await screen.findByTestId('customer-payment-modal')).toBeInTheDocument();
    expect(screen.getByTestId('payment-amount-due')).toHaveTextContent('Rs. 226.00');

    // Submit eSewa reference -> transitions to Pending Owner/Admin Verification
    fireEvent.change(screen.getByTestId('payment-tx-ref-input'), {
      target: { value: 'ESW-12345' },
    });
    fireEvent.click(screen.getByTestId('submit-payment-btn'));

    expect(await screen.findByTestId('payment-pending-banner')).toBeInTheDocument();

    // Verify PDF generation produces a valid PDF document bytes header
    const pdfDoc = buildReceiptPdfDoc({
      receiptNumber: 'RCP-20261206-001-ABCD',
      issuedAt: new Date().toISOString(),
      restaurant: {
        name: 'Royal Durbar',
        logoUrl: null,
        phone: '9800000000',
        whatsapp: '',
        email: '',
        address: 'Kathmandu',
        receiptHeader: '',
        receiptFooter: 'Thanks',
      },
      billNumber: billBase.billNumber,
      billType: 'INDIVIDUAL',
      tableNumber: 'T2',
      customerName: 'Maya',
      orderNumbers: [orderBase.orderNumber],
      items: orderBase.items,
      subtotal: 200,
      discountAmount: 0,
      serviceChargePercent: 0,
      serviceChargeAmount: 0,
      vatPercent: 13,
      vatAmount: 26,
      totalAmount: 226,
      paidAmount: 226,
      paymentMethod: 'ESEWA',
      paymentStatus: 'VERIFIED',
      transactionReference: 'ESW-12345',
    });
    const pdfBytes = pdfDoc.output('arraybuffer');
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
    const headerStr = new TextDecoder().decode(new Uint8Array(pdfBytes).slice(0, 5));
    expect(headerStr).toBe('%PDF-');
  });
});
