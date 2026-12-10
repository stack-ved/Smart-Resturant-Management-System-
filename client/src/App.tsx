import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { I18nProvider } from './context/I18nContext';
import { NetworkProvider } from './context/NetworkContext';
import { AuthProvider } from './context/AuthContext';
import { LandingPage } from './pages/LandingPage';
import { AdminPortalPage } from './pages/AdminPortalPage';
import { KitchenPortalPage } from './pages/KitchenPortalPage';
import { WaiterPortalPage } from './pages/WaiterPortalPage';
import { CustomerTableShellPage } from './pages/CustomerTableShellPage';
import { ReservationShellPage } from './pages/ReservationShellPage';

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/t/:qrToken" element={<CustomerTableShellPage />} />
      <Route path="/reserve" element={<ReservationShellPage />} />
      <Route path="/admin/*" element={<AdminPortalPage />} />
      <Route path="/kitchen/*" element={<KitchenPortalPage />} />
      <Route path="/waiter/*" element={<WaiterPortalPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <I18nProvider>
      <NetworkProvider>
        <AuthProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </AuthProvider>
      </NetworkProvider>
    </I18nProvider>
  );
}

export default App;
