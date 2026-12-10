import { useCallback, useEffect, useRef, useState } from 'react';
import { io as createSocket } from 'socket.io-client';
import type { NotificationRecord } from '@rms/shared';
import {
  Bell,
  BellRing,
  CheckCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { offlineDb } from '../../lib/offlineDb';
import { useI18n } from '../../context/I18nContext';
import { playAlertChime } from '../../lib/sound';

interface Props {
  mode: 'staff' | 'customer';
  customerSessionToken?: string | null;
  onNavigateEntity?: (notification: NotificationRecord) => void;
}

export function NotificationBell({ mode, customerSessionToken, onNavigateEntity }: Props) {
  const { language, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    return localStorage.getItem('rms_notif_sound') !== '0';
  });
  const [browserPermission, setBrowserPermission] = useState<NotificationPermission | 'unsupported'>(
    () => {
      if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
        return 'unsupported';
      }
      return window.Notification.permission;
    }
  );
  const [browserAlertsEnabled, setBrowserAlertsEnabled] = useState<boolean>(() => {
    return localStorage.getItem('rms_browser_notifs') === '1';
  });

  const playedSoundIdsRef = useRef<Set<string>>(new Set());
  const soundEnabledRef = useRef(soundEnabled);
  const browserAlertsRef = useRef(browserAlertsEnabled);
  const languageRef = useRef(language);
  soundEnabledRef.current = soundEnabled;
  browserAlertsRef.current = browserAlertsEnabled;
  languageRef.current = language;

  const basePath = mode === 'customer' ? '/api/public/notifications' : '/api/staff/notifications';

  const getHeaders = useCallback((): Record<string, string> => {
    if (mode === 'customer' && customerSessionToken) {
      return { 'X-Customer-Session': customerSessionToken };
    }
    return {};
  }, [mode, customerSessionToken]);

  const scopeKey = mode === 'customer' && customerSessionToken ? `customer:${customerSessionToken}` : 'staff';

  const loadNotifications = useCallback(async () => {
    if (mode === 'customer' && !customerSessionToken) return;
    try {
      const res = await apiRequest<{ notifications: NotificationRecord[]; unreadCount: number }>(
        basePath,
        { headers: getHeaders() }
      );
      setNotifications(res.notifications ?? []);
      setUnreadCount(Number(res.unreadCount ?? 0));
      if (res.notifications?.length) {
        await offlineDb.notifications
          .bulkPut(res.notifications.map((n) => ({ ...n, scopeKey })))
          .catch(() => undefined);
      }
    } catch {
      const cached = await offlineDb.notifications
        .where('scopeKey')
        .equals(scopeKey)
        .reverse()
        .sortBy('createdAt')
        .catch(() => []);
      if (cached.length > 0) {
        const list = cached.reverse();
        setNotifications(list);
        setUnreadCount(list.filter((n) => !n.isRead).length);
      }
    }
  }, [basePath, customerSessionToken, getHeaders, mode, scopeKey]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    if (mode === 'customer' && !customerSessionToken) return;

    const socket = createSocket(
      mode === 'customer' && customerSessionToken
        ? { auth: { customerSessionToken }, withCredentials: true }
        : { withCredentials: true }
    );

    socket.on('notification:new', (incoming: NotificationRecord) => {
      setNotifications((prev) => {
        if (prev.some((n) => n.id === incoming.id)) return prev;
        return [incoming, ...prev].slice(0, 60);
      });
      if (!incoming.isRead) {
        setUnreadCount((c) => c + 1);
      }

      // Deduplicated sound alert per notification ID
      if (soundEnabledRef.current && !playedSoundIdsRef.current.has(incoming.id)) {
        playedSoundIdsRef.current.add(incoming.id);
        playAlertChime(incoming.type.includes('READY') ? 'ready_order' : 'new_order');
      }

      // Browser Notification ONLY if explicitly enabled and already granted (never request on event)
      if (
        browserAlertsRef.current &&
        typeof window !== 'undefined' &&
        typeof window.Notification !== 'undefined' &&
        window.Notification.permission === 'granted'
      ) {
        try {
          const title =
            languageRef.current === 'ne' && incoming.titleNe ? incoming.titleNe : incoming.titleEn;
          const body =
            languageRef.current === 'ne' && incoming.messageNe
              ? incoming.messageNe
              : incoming.messageEn;
          new window.Notification(title, { body, tag: incoming.id });
        } catch {
          // Safe fallback if browser blocks constructor
        }
      }
    });

    socket.on('connect', () => {
      loadNotifications();
    });

    return () => {
      socket.disconnect();
    };
  }, [customerSessionToken, loadNotifications, mode]);

  async function handleEnableBrowserAlerts() {
    if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
      setBrowserPermission('unsupported');
      return;
    }
    try {
      const result = await window.Notification.requestPermission();
      setBrowserPermission(result);
      if (result === 'granted') {
        setBrowserAlertsEnabled(true);
        localStorage.setItem('rms_browser_notifs', '1');
      } else {
        setBrowserAlertsEnabled(false);
        localStorage.setItem('rms_browser_notifs', '0');
      }
    } catch {
      setBrowserPermission('denied');
    }
  }

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    localStorage.setItem('rms_notif_sound', next ? '1' : '0');
  }

  async function handleMarkRead(n: NotificationRecord) {
    if (!n.isRead) {
      try {
        const res = await apiRequest<{ notification: NotificationRecord }>(
          `${basePath}/${n.id}/read`,
          { method: 'PATCH', headers: getHeaders() }
        );
        setNotifications((prev) => prev.map((x) => (x.id === n.id ? res.notification : x)));
        setUnreadCount((c) => Math.max(0, c - 1));
      } catch {
        // ignore
      }
    }
    if (onNavigateEntity) {
      onNavigateEntity(n);
      setOpen(false);
    }
  }

  async function handleMarkAllRead() {
    try {
      await apiRequest<{ updatedCount: number }>(`${basePath}/read-all`, {
        method: 'POST',
        headers: getHeaders(),
      });
      setNotifications((prev) =>
        prev.map((n) => ({ ...n, isRead: true, readAt: n.readAt ?? new Date().toISOString() }))
      );
      setUnreadCount(0);
    } catch {
      // ignore
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="notification-bell-btn"
        aria-label={t.notificationsSection.title}
        className="relative inline-flex items-center justify-center rounded-xl border border-stone-300 bg-white p-2 text-stone-700 shadow-xs transition hover:border-amber-500 hover:text-stone-900"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl border border-stone-200 bg-white shadow-xl z-50 overflow-hidden"
          data-testid="notification-drawer"
        >
          <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
            <div>
              <p className="text-sm font-bold text-stone-900">{t.notificationsSection.title}</p>
              <p className="text-[11px] text-stone-500">
                {unreadCount} {t.notificationsSection.unread}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleSound}
                title={soundEnabled ? t.notificationsSection.soundOn : t.notificationsSection.soundMuted}
                data-testid="notification-sound-toggle"
                className="rounded-lg border border-stone-200 p-1.5 text-stone-600 hover:bg-stone-100"
              >
                {soundEnabled ? <Volume2 className="h-3.5 w-3.5 text-amber-700" /> : <VolumeX className="h-3.5 w-3.5" />}
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  data-testid="notification-mark-all-btn"
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2 py-1 text-[11px] font-semibold text-stone-700 hover:bg-stone-100"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  {t.notificationsSection.markAllRead}
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                aria-label="Close notifications"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {browserPermission !== 'unsupported' && (
            <div className="border-b border-stone-100 bg-stone-50/80 px-4 py-2 flex items-center justify-between gap-2 text-[11px]">
              {browserPermission === 'granted' ? (
                <>
                  <span className="text-emerald-700 font-medium inline-flex items-center gap-1">
                    <BellRing className="h-3.5 w-3.5" />
                    Browser alerts {browserAlertsEnabled ? 'enabled' : 'paused'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !browserAlertsEnabled;
                      setBrowserAlertsEnabled(next);
                      localStorage.setItem('rms_browser_notifs', next ? '1' : '0');
                    }}
                    className="rounded-md border border-stone-300 bg-white px-2 py-0.5 font-semibold text-stone-700"
                  >
                    {browserAlertsEnabled ? 'Pause' : 'Resume'}
                  </button>
                </>
              ) : browserPermission === 'denied' ? (
                <span className="text-stone-500">{t.notificationsSection.browserBlocked}</span>
              ) : (
                <button
                  type="button"
                  onClick={handleEnableBrowserAlerts}
                  data-testid="enable-browser-notifs-btn"
                  className="inline-flex items-center gap-1.5 font-semibold text-amber-800 hover:underline"
                >
                  <BellRing className="h-3.5 w-3.5" />
                  {t.notificationsSection.enableBrowserAlerts}
                </button>
              )}
            </div>
          )}

          <div className="max-h-96 overflow-y-auto divide-y divide-stone-100">
            {notifications.length === 0 ? (
              <p className="p-6 text-center text-xs text-stone-500">{t.notificationsSection.empty}</p>
            ) : (
              notifications.map((n) => {
                const title = language === 'ne' && n.titleNe ? n.titleNe : n.titleEn;
                const msg = language === 'ne' && n.messageNe ? n.messageNe : n.messageEn;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => handleMarkRead(n)}
                    data-testid={`notification-item-${n.id}`}
                    className={`w-full px-4 py-3 text-left transition hover:bg-amber-50/40 ${
                      n.isRead ? 'bg-white' : 'bg-amber-50/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className={`text-xs ${n.isRead ? 'font-medium text-stone-800' : 'font-bold text-stone-950'}`}>
                        {title}
                      </p>
                      {!n.isRead && <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-600" />}
                    </div>
                    <p className="mt-0.5 text-[11px] text-stone-600">{msg}</p>
                    <p className="mt-1 text-[10px] text-stone-400">
                      {new Date(n.createdAt).toLocaleString()}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
