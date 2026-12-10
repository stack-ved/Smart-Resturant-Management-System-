import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { PublicStaffProfile, RestaurantSettings, SessionInfo } from '@rms/shared';
import { ApiError, apiRequest } from '../lib/api';
import { getMetaValue, offlineDb, setMetaValue } from '../lib/offlineDb';
import { isNetworkConnectivityError } from '../lib/syncEngine';

const CACHED_STAFF_SESSION_KEY = 'cached_staff_session_profile';

interface AuthContextValue {
  session: SessionInfo | null;
  loading: boolean;
  restaurant: RestaurantSettings | null;
  login: (payload: {
    username: string;
    pin: string;
    portal?: 'ADMIN' | 'KITCHEN' | 'WAITER';
  }) => Promise<SessionInfo>;
  logout: () => Promise<void>;
  selectActiveChef: (chefId: string, pin?: string) => Promise<PublicStaffProfile>;
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [restaurant, setRestaurant] = useState<RestaurantSettings | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSession = useCallback(async () => {
    try {
      const publicSettings = await apiRequest<RestaurantSettings>('/api/public/restaurant');
      setRestaurant(publicSettings);
      await offlineDb.settings.put(publicSettings).catch(() => undefined);
    } catch {
      const cached = await offlineDb.settings.get('default').catch(() => undefined);
      if (cached) setRestaurant(cached);
    }

    try {
      const me = await apiRequest<SessionInfo>('/api/auth/me');
      setSession(me);
      // Store only non-secret profile metadata for offline continuity (no PINs or cookies)
      await setMetaValue(CACHED_STAFF_SESSION_KEY, me).catch(() => undefined);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        setSession(null);
        await offlineDb.meta.delete(CACHED_STAFF_SESSION_KEY).catch(() => undefined);
      } else if (isNetworkConnectivityError(err)) {
        const cached = await getMetaValue<SessionInfo>(CACHED_STAFF_SESSION_KEY);
        if (cached && (!cached.expiresAt || new Date(cached.expiresAt).getTime() > Date.now())) {
          setSession(cached);
        } else {
          setSession(null);
        }
      } else {
        setSession(null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
    function handleOnline() {
      void refreshSession();
    }
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [refreshSession]);

  async function login(payload: {
    username: string;
    pin: string;
    portal?: 'ADMIN' | 'KITCHEN' | 'WAITER';
  }): Promise<SessionInfo> {
    const data = await apiRequest<SessionInfo>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setSession(data);
    await setMetaValue(CACHED_STAFF_SESSION_KEY, data).catch(() => undefined);
    return data;
  }

  async function logout() {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore offline logout transport errors
    } finally {
      setSession(null);
      await offlineDb.meta.delete(CACHED_STAFF_SESSION_KEY).catch(() => undefined);
    }
  }

  async function selectActiveChef(chefId: string, pin?: string) {
    const res = await apiRequest<{ activeChef: PublicStaffProfile }>(
      '/api/auth/kitchen/select-chef',
      {
        method: 'POST',
        body: JSON.stringify({ chefId, pin }),
      }
    );
    setSession((prev) => {
      if (!prev) return prev;
      const next = { ...prev, activeChef: res.activeChef };
      void setMetaValue(CACHED_STAFF_SESSION_KEY, next).catch(() => undefined);
      return next;
    });
    return res.activeChef;
  }

  return (
    <AuthContext.Provider
      value={{ session, loading, restaurant, login, logout, selectActiveChef, refreshSession }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
