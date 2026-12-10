import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AuthProvider } from '../context/AuthContext';
import { AppRoutes } from '../App';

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

describe('Phase 6 — Public /reserve UI, SERVED Feedback Trigger & Admin Tabs', () => {
  beforeEach(() => {
    localStorage.clear();
    for (const k of Object.keys(socketHandlers)) delete socketHandlers[k];
  });

  it('submits reservation on /reserve showing PENDING status and updates live on approval', async () => {
    const pendingRes = {
      id: 'res-1',
      reservationNumber: 'RSV-20300515-001-AAAA',
      customerName: 'Sita Poudel',
      reservationDate: '2030-05-15',
      reservationTime: '19:00',
      durationMinutes: 90,
      guestCount: 4,
      occasion: 'Family Dinner',
      specialNotes: 'Window seat',
      status: 'PENDING',
      tableNumber: null,
      reviewNote: '',
      cancellationReason: '',
      checkedInAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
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
        return new Response(JSON.stringify({ error: 'Not authenticated' }), { status: 401 });
      }
      if (url.includes('/api/public/reservations') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            reservation: pendingRes,
            accessToken: 'rsv_tok_1234567890abcdef',
            duplicate: false,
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
            <MemoryRouter initialEntries={['/reserve']}>
              <AppRoutes />
            </MemoryRouter>
          </AuthProvider>
        </NetworkProvider>
      </I18nProvider>
    );

    const form = await screen.findByTestId('public-reservation-form');
    expect(form).toBeTruthy();

    fireEvent.change(screen.getByTestId('reserve-name-input'), { target: { value: 'Sita Poudel' } });
    fireEvent.change(screen.getByTestId('reserve-phone-input'), { target: { value: '9841223344' } });
    fireEvent.change(screen.getByTestId('reserve-date-input'), { target: { value: '2030-05-15' } });
    fireEvent.change(screen.getByTestId('reserve-time-input'), { target: { value: '19:00' } });
    fireEvent.click(screen.getByTestId('submit-reservation-btn'));

    const statusCard = await screen.findByTestId('reservation-status-card');
    expect(statusCard.textContent).toContain('RSV-20300515-001-AAAA');
    expect(statusCard.textContent).toContain('NOT confirmed until reviewed and approved');
    expect(screen.getByTestId('reservation-status-badge').textContent).toContain('Pending Approval');

    // Live Socket.IO approval updates UI privately
    await act(async () => {
      socketHandlers['reservation:approved']?.forEach((cb) =>
        cb({
          ...pendingRes,
          status: 'APPROVED',
          tableNumber: 'T4',
          reviewNote: 'Window table ready',
        })
      );
    });

    expect(screen.getByTestId('reservation-status-badge').textContent).toContain('Approved');
    expect(statusCard.textContent).toContain('Table T4');
  });

  it('triggers CustomerFeedbackModal ONLY when own order reaches SERVED (never on READY), ignores other customers, and submits review', async () => {
    const orderBase = {
      id: 'ord-fb-1',
      orderNumber: 'ORD-20261207-100-FEED',
      tableId: 'tbl-1',
      tableNumber: 'T1',
      customerSessionId: 'cs-alice',
      customerName: 'Alice',
      customerPhone: '9841000011',
      status: 'NEW',
      rejectionReason: null,
      subtotal: 240,
      discountAmount: 0,
      vatAmount: 31.2,
      serviceChargeAmount: 0,
      totalAmount: 271.2,
      version: 1,
      items: [
        {
          id: 'oi-1',
          menuItemId: 'item-momo',
          itemNameEn: 'Steam Momo',
          itemNameNe: '',
          sizeName: null,
          spiceLevel: null,
          addons: [],
          specialInstructions: '',
          quantity: 1,
          unitPrice: 240,
          addonsTotal: 0,
          lineTotal: 240,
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

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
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
        return new Response(JSON.stringify({ error: 'Not authenticated' }), { status: 401 });
      }
      if (url.includes('/api/public/tables/resolve/')) {
        return new Response(
          JSON.stringify({
            tableId: 'tbl-1',
            tableNumber: 'T1',
            label: 'Window',
            capacity: 4,
            status: 'OCCUPIED',
            effectiveTableId: 'tbl-1',
            effectiveTableNumber: 'T1',
            mergedIntoTableNumber: null,
            restaurant: { restaurantName: 'Royal Heritage' },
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
        return new Response(JSON.stringify({ methods: [] }), { status: 200 });
      }
      if (url.includes('/api/public/customer-sessions')) {
        return new Response(
          JSON.stringify({
            sessionToken: 'cust_sess_alice_token_1234',
            session: {
              id: 'cs-alice',
              tableId: 'tbl-1',
              tableNumber: 'T1',
              effectiveTableId: 'tbl-1',
              effectiveTableNumber: 'T1',
              customerName: 'Alice',
              customerPhone: '9841000011',
              language: 'en',
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/public/feedback/my')) {
        return new Response(JSON.stringify({ reviews: [] }), { status: 200 });
      }
      if (url.includes('/api/public/orders')) {
        return new Response(JSON.stringify({ orders: [] }), { status: 200 });
      }
      if (url.includes('/api/public/bills')) {
        return new Response(JSON.stringify({ bills: [] }), { status: 200 });
      }
      if (url.includes('/api/public/feedback') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            review: {
              id: 'rev-1',
              orderId: 'ord-fb-1',
              orderNumber: orderBase.orderNumber,
              tableNumber: 'T1',
              customerName: 'Alice',
              overallRating: 5,
              tasteRating: 5,
              qualityRating: 5,
              presentationRating: 5,
              serviceRating: 5,
              ambienceRating: 5,
              comment: 'Awesome!',
              status: 'PUBLISHED',
              itemRatings: [],
              createdAt: new Date().toISOString(),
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
            <MemoryRouter initialEntries={['/t/tbl_t1_feedback_test']}>
              <AppRoutes />
            </MemoryRouter>
          </AuthProvider>
        </NetworkProvider>
      </I18nProvider>
    );

    expect((await screen.findAllByText('Table T1')).length).toBeGreaterThanOrEqual(1);

    // Another customer's SERVED order must NOT trigger Alice's feedback modal
    await act(async () => {
      socketHandlers['order:updated']?.forEach((cb) =>
        cb({
          ...orderBase,
          id: 'ord-other',
          customerSessionId: 'cs-other',
          status: 'SERVED',
        })
      );
    });
    expect(screen.queryByTestId('customer-feedback-modal')).toBeNull();

    // Own order at ACCEPTED / PREPARING / READY must NOT open feedback modal
    await act(async () => {
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'ACCEPTED' }));
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'PREPARING' }));
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'READY' }));
    });
    expect(screen.queryByTestId('customer-feedback-modal')).toBeNull();

    // Own order reaches SERVED -> feedback modal MUST open
    await act(async () => {
      socketHandlers['order:updated']?.forEach((cb) => cb({ ...orderBase, status: 'SERVED' }));
    });

    const fbModal = await screen.findByTestId('customer-feedback-modal');
    expect(fbModal).toBeTruthy();

    fireEvent.change(screen.getByTestId('feedback-comment-input'), {
      target: { value: 'Awesome!' },
    });
    fireEvent.click(screen.getByTestId('submit-feedback-btn'));

    expect(await screen.findByTestId('feedback-success-state')).toBeTruthy();
  });
});
