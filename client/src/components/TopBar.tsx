import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { NotificationRecord } from '@rms/shared';
import {
  AlertTriangle,
  Clock,
  Globe,
  LogOut,
  RefreshCw,
  UtensilsCrossed,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useNetwork } from '../context/NetworkContext';
import { useAuth } from '../context/AuthContext';
import { NotificationBell } from './notifications/NotificationBell';
import { SyncStatusDrawer } from './SyncStatusDrawer';

interface TopBarProps {
  portalTitle?: string;
  customerSessionToken?: string | null;
  onNavigateNotification?: (notification: NotificationRecord) => void;
  onReviewOrderConflict?: (payload: Record<string, unknown>, clientMutationId: string) => void;
}

export function TopBar({
  portalTitle,
  customerSessionToken,
  onNavigateNotification,
  onReviewOrderConflict,
}: TopBarProps) {
  const { language, setLanguage, t } = useI18n();
  const { syncState, pendingOutboxCount, conflictCount, failedCount } = useNetwork();
  const { session, restaurant, logout } = useAuth();
  const [syncDrawerOpen, setSyncDrawerOpen] = useState(false);

  const statusMeta = {
    ONLINE: {
      label: t.online,
      icon: Wifi,
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    },
    OFFLINE: {
      label: t.offline,
      icon: WifiOff,
      cls: 'bg-rose-50 text-rose-700 border-rose-200',
    },
    SYNCING: {
      label: t.syncing,
      icon: RefreshCw,
      cls: 'bg-amber-50 text-amber-700 border-amber-200',
    },
    PENDING_SYNC: {
      label: t.pendingSync,
      icon: Clock,
      cls: 'bg-amber-50 text-amber-800 border-amber-300',
    },
    SYNC_FAILED: {
      label: t.syncFailed,
      icon: AlertTriangle,
      cls: 'bg-rose-50 text-rose-700 border-rose-300',
    },
  }[syncState];

  const StatusIcon = statusMeta.icon;
  const totalAttentionCount = pendingOutboxCount + conflictCount + failedCount;

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-stone-200/80 bg-[#FAF7F2]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to="/"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#1C1917] text-amber-300 shadow-sm"
              aria-label="Home"
            >
              {restaurant?.logoUrl ? (
                <img
                  src={restaurant.logoUrl}
                  alt={restaurant.restaurantName}
                  className="h-full w-full rounded-xl object-cover"
                />
              ) : (
                <UtensilsCrossed className="h-5 w-5" />
              )}
            </Link>
            <div className="min-w-0">
              <p className="font-display truncate text-lg font-bold tracking-tight text-stone-900 sm:text-xl">
                {restaurant?.restaurantName || t.appName}
              </p>
              {portalTitle && (
                <p className="truncate text-xs font-medium text-stone-500">{portalTitle}</p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setSyncDrawerOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition hover:opacity-90 ${statusMeta.cls}`}
              data-testid="connection-status"
              title={t.offlineSync.title}
            >
              <StatusIcon
                className={`h-3.5 w-3.5 ${syncState === 'SYNCING' ? 'animate-spin' : ''}`}
              />
              <span className="hidden sm:inline">{statusMeta.label}</span>
              {totalAttentionCount > 0 && (
                <span
                  className="rounded-full bg-stone-900/10 px-1.5 text-[11px] font-semibold"
                  data-testid="sync-pending-badge"
                >
                  {totalAttentionCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setLanguage(language === 'en' ? 'ne' : 'en')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 shadow-xs transition hover:border-amber-500 hover:text-stone-900"
              aria-label={t.language}
              data-testid="language-switcher"
            >
              <Globe className="h-3.5 w-3.5 text-amber-600" />
              <span>{language === 'en' ? 'नेपाली' : 'English'}</span>
            </button>

            {(session || customerSessionToken) && (
              <NotificationBell
                mode={customerSessionToken ? 'customer' : 'staff'}
                customerSessionToken={customerSessionToken}
                onNavigateEntity={onNavigateNotification}
              />
            )}

            {session && (
              <button
                type="button"
                onClick={logout}
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-700 transition hover:bg-stone-100"
                data-testid="logout-btn"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t.logout}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <SyncStatusDrawer
        open={syncDrawerOpen}
        onClose={() => setSyncDrawerOpen(false)}
        onReviewOrderConflict={onReviewOrderConflict}
      />
    </>
  );
}
