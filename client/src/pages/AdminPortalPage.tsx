import { useState } from 'react';
import {
  BarChart3,
  Boxes,
  CalendarCheck,
  ClipboardList,
  CreditCard,
  FileEdit,
  FileText,
  LayoutDashboard,
  Menu,
  QrCode,
  Settings,
  Star,
  Table2,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type { NotificationRecord } from '@rms/shared';
import { TopBar } from '../components/TopBar';
import { StaffLoginCard } from '../components/StaffLoginCard';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../context/I18nContext';
import { AdminOverviewSection } from '../components/admin/AdminOverviewSection';
import { AdminSettingsSection } from '../components/admin/AdminSettingsSection';
import { AdminStaffSection } from '../components/admin/AdminStaffSection';
import { AdminTablesSection } from '../components/admin/AdminTablesSection';
import { AdminQrSection } from '../components/admin/AdminQrSection';
import { AdminAuditSection } from '../components/admin/AdminAuditSection';
import { AdminMenuSection } from '../components/admin/AdminMenuSection';
import { AdminOrdersSection } from '../components/admin/AdminOrdersSection';
import { AdminPaymentsSection } from '../components/admin/AdminPaymentsSection';
import { AdminReservationsSection } from '../components/admin/AdminReservationsSection';
import { AdminFeedbackSection } from '../components/admin/AdminFeedbackSection';
import { AdminInventorySection } from '../components/admin/AdminInventorySection';
import { AdminReportsSection } from '../components/admin/AdminReportsSection';
import { OrderRequestsPanel } from '../components/staff/OrderRequestsPanel';

type AdminTab =
  | 'overview'
  | 'orders'
  | 'requests'
  | 'payments'
  | 'reports'
  | 'inventory'
  | 'reservations'
  | 'reviews'
  | 'menu'
  | 'settings'
  | 'staff'
  | 'tables'
  | 'qr'
  | 'audit';

export function AdminPortalPage() {
  const { session, loading } = useAuth();
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [focusQrTableId, setFocusQrTableId] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle={t.ownerAdminPortal} />
        <div className="p-8 text-center text-sm text-stone-500">Loading...</div>
      </div>
    );
  }

  const authorized =
    session && (session.staff.role === 'OWNER' || session.staff.role === 'ADMIN');

  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#FAF7F2]">
        <TopBar portalTitle={t.ownerAdminPortal} />
        <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
          <StaffLoginCard
            portal="ADMIN"
            title={t.ownerAdminPortal}
            subtitle="Owner & Admin PIN Authentication"
          />
        </main>
      </div>
    );
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: t.overview, icon: LayoutDashboard },
    { id: 'orders', label: t.orders, icon: ClipboardList },
    { id: 'requests', label: t.orderRequests, icon: FileEdit },
    { id: 'payments', label: t.payments, icon: CreditCard },
    { id: 'reports', label: t.reports, icon: BarChart3 },
    { id: 'inventory', label: t.inventory, icon: Boxes },
    { id: 'reservations', label: t.reservations, icon: CalendarCheck },
    { id: 'reviews', label: t.reviews, icon: Star },
    { id: 'menu', label: t.menu, icon: UtensilsCrossed },
    { id: 'settings', label: t.settings, icon: Settings },
    { id: 'staff', label: t.staff, icon: Users },
    { id: 'tables', label: t.tables, icon: Table2 },
    { id: 'qr', label: t.qrCodes, icon: QrCode },
    { id: 'audit', label: t.auditLog, icon: FileText },
  ];

  function selectTab(tab: AdminTab) {
    setActiveTab(tab);
    setMobileMenuOpen(false);
  }

  function handleNotificationNavigate(n: NotificationRecord) {
    if (n.entityType === 'ingredient') selectTab('inventory');
    else if (n.entityType === 'order_request') selectTab('requests');
    else if (n.entityType === 'payment' || n.entityType === 'bill') selectTab('payments');
    else if (n.entityType === 'reservation') selectTab('reservations');
    else if (n.entityType === 'customer_review') selectTab('reviews');
    else if (n.entityType === 'order') selectTab('orders');
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2]">
      <div className="no-print">
        <TopBar
          portalTitle={t.ownerAdminPortal}
          onNavigateNotification={handleNotificationNavigate}
        />
      </div>

      <div className="mx-auto flex max-w-7xl flex-col lg:flex-row">
        {/* Mobile section bar */}
        <div className="no-print flex items-center justify-between border-b border-stone-200 bg-white px-4 py-2.5 lg:hidden">
          <span className="text-xs font-bold uppercase tracking-wider text-stone-700">
            {navItems.find((n) => n.id === activeTab)?.label}
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-700"
            aria-label="Toggle Menu"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            Menu
          </button>
        </div>

        {/* Sidebar Navigation */}
        <aside
          className={`no-print border-b border-stone-200 bg-white p-4 lg:min-h-[calc(100vh-65px)] lg:w-64 lg:shrink-0 lg:border-b-0 lg:border-r ${
            mobileMenuOpen ? 'block' : 'hidden lg:block'
          }`}
        >
          <div className="mb-4 rounded-2xl border border-amber-200/70 bg-amber-50/50 p-3.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
              {t.roles[session.staff.role]}
              {session.staff.isPrimaryOwner ? ` · ${t.primaryOwner}` : ''}
            </p>
            <p className="mt-0.5 truncate text-sm font-bold text-stone-900">
              {session.staff.fullName}
            </p>
            <p className="text-[11px] text-stone-500">@{session.staff.username}</p>
          </div>

          <nav className="space-y-1" aria-label="Admin navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  data-testid={`admin-nav-${item.id}`}
                  className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-xs font-semibold transition ${
                    active
                      ? 'bg-[#1C1917] text-amber-100 shadow-xs'
                      : 'text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  <Icon className={`h-4 w-4 ${active ? 'text-amber-300' : 'text-stone-500'}`} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Content Area */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8">
          {activeTab === 'overview' && (
            <AdminOverviewSection onNavigate={(tab) => selectTab(tab)} />
          )}
          {activeTab === 'orders' && <AdminOrdersSection />}
          {activeTab === 'requests' && <OrderRequestsPanel />}
          {activeTab === 'payments' && <AdminPaymentsSection />}
          {activeTab === 'reports' && <AdminReportsSection />}
          {activeTab === 'inventory' && <AdminInventorySection />}
          {activeTab === 'reservations' && <AdminReservationsSection />}
          {activeTab === 'reviews' && <AdminFeedbackSection />}
          {activeTab === 'menu' && <AdminMenuSection />}
          {activeTab === 'settings' && <AdminSettingsSection />}
          {activeTab === 'staff' && <AdminStaffSection />}
          {activeTab === 'tables' && (
            <AdminTablesSection
              onOpenQr={(tableId) => {
                setFocusQrTableId(tableId);
                selectTab('qr');
              }}
            />
          )}
          {activeTab === 'qr' && <AdminQrSection focusTableId={focusQrTableId} />}
          {activeTab === 'audit' && <AdminAuditSection />}
        </main>
      </div>
    </div>
  );
}
