import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../context/I18nContext';
import { NetworkProvider } from '../context/NetworkContext';
import { AuthProvider } from '../context/AuthContext';
import { AppRoutes } from '../App';

describe('Phase 1 Client Shell & Language Switcher', () => {
  beforeEach(() => {
    localStorage.clear();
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
      return new Response(JSON.stringify({ error: 'Not authenticated' }), { status: 401 });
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

  it('renders landing portals and switches language between English and Nepali', async () => {
    renderAt('/');

    expect(
      await screen.findByRole('heading', { name: 'Himalayan Bistro' })
    ).toBeInTheDocument();
    expect(screen.getByText('Owner / Admin Portal')).toBeInTheDocument();

    const switcher = screen.getByTestId('language-switcher');
    fireEvent.click(switcher);

    expect(screen.getByText('मालिक / एडमिन पोर्टल')).toBeInTheDocument();
  });

  it('renders staff PIN login card on /admin when unauthenticated', async () => {
    renderAt('/admin');
    expect(await screen.findByTestId('login-username')).toBeInTheDocument();
    expect(screen.getByTestId('login-pin')).toBeInTheDocument();
    expect(screen.getByTestId('login-submit')).toBeInTheDocument();
  });
});
