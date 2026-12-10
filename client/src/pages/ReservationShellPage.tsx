import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { io as createSocket, type Socket } from 'socket.io-client';
import type { PublicReservationStatusView } from '@rms/shared';
import {
  CalendarCheck,
  CheckCircle2,
  Clock,
  KeyRound,
  Search,
  Users,
  XCircle,
} from 'lucide-react';
import { TopBar } from '../components/TopBar';
import { apiRequest, ApiError } from '../lib/api';
import { isNetworkConnectivityError } from '../lib/syncEngine';
import { useI18n } from '../context/I18nContext';
import { useNetwork } from '../context/NetworkContext';

const STORAGE_KEY = 'rms_public_reservation_tracker';

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ReservationShellPage() {
  const { t } = useI18n();
  const { isOnline, enqueueMutation, reportOfflineError } = useNetwork();
  const [offlineQueuedMessage, setOfflineQueuedMessage] = useState<string | null>(null);

  const [form, setForm] = useState({
    customerName: '',
    customerPhone: '',
    reservationDate: getTodayDateString(),
    reservationTime: '19:00',
    guestCount: '2',
    occasion: '',
    specialNotes: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tracked, setTracked] = useState<PublicReservationStatusView | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);

  // Manual tracker lookup
  const [showLookup, setShowLookup] = useState(false);
  const [lookupNumber, setLookupNumber] = useState('');
  const [lookupToken, setLookupToken] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [showCancelBox, setShowCancelBox] = useState(false);

  const mutationIdRef = useRef<string | null>(null);
  const socketRef = useRef<Socket | null>(null);

  const fetchCurrentStatus = useCallback(async (token: string, expectedNum?: string) => {
    try {
      const qs = expectedNum ? `?reservationNumber=${encodeURIComponent(expectedNum)}` : '';
      const res = await apiRequest<{ reservation: PublicReservationStatusView }>(
        `/api/public/reservations/current${qs}`,
        { headers: { 'X-Reservation-Token': token } }
      );
      setTracked(res.reservation);
      setAccessToken(token);
      setError(null);
    } catch (err) {
      if (expectedNum) {
        setError(err instanceof ApiError ? err.message : 'Unable to find matching reservation');
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    }
  }, []);

  useEffect(() => {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { reservationNumber?: string; accessToken?: string };
      if (parsed.accessToken) {
        fetchCurrentStatus(parsed.accessToken, parsed.reservationNumber);
      }
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }, [fetchCurrentStatus]);

  useEffect(() => {
    if (!accessToken) return;
    const socket = createSocket({
      auth: { reservationAccessToken: accessToken },
      withCredentials: true,
    });
    socketRef.current = socket;

    const applyUpdate = (incoming: PublicReservationStatusView) => {
      setTracked((prev) => (!prev || prev.id === incoming.id ? incoming : prev));
    };

    socket.on('reservation:approved', applyUpdate);
    socket.on('reservation:rejected', applyUpdate);
    socket.on('reservation:cancelled', applyUpdate);
    socket.on('reservation:table-assigned', applyUpdate);
    socket.on('reservation:updated', applyUpdate);

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [accessToken]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    if (!mutationIdRef.current) {
      mutationIdRef.current =
        typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`;
    }

    const payload = {
      clientMutationId: mutationIdRef.current,
      customerName: form.customerName.trim(),
      customerPhone: form.customerPhone.trim(),
      reservationDate: form.reservationDate,
      reservationTime: form.reservationTime,
      guestCount: Number(form.guestCount),
      occasion: form.occasion.trim(),
      specialNotes: form.specialNotes.trim(),
    };

    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationIdRef.current,
        entityType: 'reservation',
        entityId: mutationIdRef.current,
        operation: 'RESERVATION_CREATE',
        payload,
        actorType: 'PUBLIC',
      });
      mutationIdRef.current = null;
      setOfflineQueuedMessage(
        `${t.offlineSync.queuedBadge}: Reservation request saved offline and will synchronize automatically when internet returns.`
      );
      setSubmitting(false);
      return;
    }

    try {
      const res = await apiRequest<{
        reservation: PublicReservationStatusView;
        accessToken: string | null;
      }>('/api/public/reservations', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      mutationIdRef.current = null;
      setOfflineQueuedMessage(null);
      setTracked(res.reservation);
      if (res.accessToken) {
        setAccessToken(res.accessToken);
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            reservationNumber: res.reservation.reservationNumber,
            accessToken: res.accessToken,
          })
        );
      }
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationIdRef.current!,
          entityType: 'reservation',
          entityId: mutationIdRef.current!,
          operation: 'RESERVATION_CREATE',
          payload,
          actorType: 'PUBLIC',
        });
        mutationIdRef.current = null;
        setOfflineQueuedMessage(
          `${t.offlineSync.queuedBadge}: Reservation request saved offline and will synchronize automatically when internet returns.`
        );
        return;
      }
      setError(err instanceof ApiError ? err.message : 'Unable to submit reservation request');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!lookupToken.trim()) {
      setError('Private tracking token is required');
      return;
    }
    await fetchCurrentStatus(lookupToken.trim(), lookupNumber.trim() || undefined);
    setShowLookup(false);
  }

  async function handleCancelReservation(e: React.FormEvent) {
    e.preventDefault();
    if (!accessToken || !tracked) return;
    setError(null);
    try {
      const res = await apiRequest<{ reservation: PublicReservationStatusView }>(
        '/api/public/reservations/cancel',
        {
          method: 'POST',
          headers: { 'X-Reservation-Token': accessToken },
          body: JSON.stringify({ reason: cancelReason.trim() }),
        }
      );
      setTracked(res.reservation);
      setShowCancelBox(false);
      setCancelReason('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to cancel reservation');
    }
  }

  return (
    <div className="min-h-screen bg-[#FAF7F2]">
      <TopBar portalTitle={t.customerReservation} />
      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl font-bold text-stone-900">
              {t.reservation.title}
            </h1>
            <p className="mt-1 text-sm text-stone-600">{t.reservation.subtitle}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowLookup((v) => !v)}
              data-testid="toggle-lookup-btn"
              className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
            >
              <Search className="h-3.5 w-3.5" />
              {t.reservation.trackAnother}
            </button>
            <Link
              to="/"
              className="rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-600 hover:bg-stone-50"
            >
              Home
            </Link>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700"
          >
            {error}
          </div>
        )}

        {offlineQueuedMessage && (
          <div
            data-testid="reservation-offline-queued"
            className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-semibold text-amber-950"
          >
            {offlineQueuedMessage}
          </div>
        )}

        {showLookup && (
          <form
            onSubmit={handleLookup}
            className="rounded-3xl border border-stone-200 bg-white p-5 shadow-xs space-y-3"
          >
            <h2 className="text-sm font-bold text-stone-900">{t.reservation.trackAnother}</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                placeholder="Reservation # (e.g. RSV-...)"
                value={lookupNumber}
                onChange={(e) => setLookupNumber(e.target.value)}
                className="rounded-xl border border-stone-300 px-3 py-2 text-xs"
              />
              <input
                type="text"
                required
                placeholder="Private Tracking Token (rsv_...)"
                value={lookupToken}
                onChange={(e) => setLookupToken(e.target.value)}
                className="rounded-xl border border-stone-300 px-3 py-2 text-xs"
              />
            </div>
            <button
              type="submit"
              className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
            >
              {t.reservation.trackButton}
            </button>
          </form>
        )}

        {tracked ? (
          <section
            data-testid="reservation-status-card"
            className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm space-y-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-100 pb-4">
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-11 w-11 items-center justify-center rounded-2xl ${
                    tracked.status === 'APPROVED'
                      ? 'bg-emerald-100 text-emerald-700'
                      : tracked.status === 'REJECTED' || tracked.status === 'CANCELLED'
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {tracked.status === 'APPROVED' ? (
                    <CheckCircle2 className="h-6 w-6" />
                  ) : tracked.status === 'REJECTED' || tracked.status === 'CANCELLED' ? (
                    <XCircle className="h-6 w-6" />
                  ) : (
                    <Clock className="h-6 w-6" />
                  )}
                </div>
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                    {t.reservation.referenceLabel}: {tracked.reservationNumber}
                  </p>
                  <h2 className="font-display text-xl font-bold text-stone-900">
                    {tracked.status === 'PENDING'
                      ? t.reservation.pendingHeadline
                      : t.reservation.status[tracked.status]}
                  </h2>
                </div>
              </div>

              <span
                data-testid="reservation-status-badge"
                className={`rounded-full px-3 py-1 text-xs font-bold ${
                  tracked.status === 'APPROVED'
                    ? 'bg-emerald-50 text-emerald-700'
                    : tracked.status === 'REJECTED' || tracked.status === 'CANCELLED'
                      ? 'bg-rose-50 text-rose-700'
                      : tracked.status === 'COMPLETED'
                        ? 'bg-stone-100 text-stone-700'
                        : 'bg-amber-50 text-amber-800'
                }`}
              >
                {t.reservation.status[tracked.status]}
              </span>
            </div>

            {tracked.status === 'PENDING' && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900">
                {t.reservation.pendingDescription}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="rounded-2xl bg-stone-50 p-3.5 space-y-1">
                <p className="text-stone-500">{t.reservation.fullName}</p>
                <p className="font-bold text-stone-900">{tracked.customerName}</p>
              </div>
              <div className="rounded-2xl bg-stone-50 p-3.5 space-y-1">
                <p className="text-stone-500">
                  {t.reservation.date} & {t.reservation.time}
                </p>
                <p className="font-bold text-stone-900">
                  {tracked.reservationDate} · {tracked.reservationTime} ({tracked.guestCount} guests)
                </p>
              </div>
              {tracked.tableNumber && (
                <div className="rounded-2xl bg-emerald-50 p-3.5 space-y-1 sm:col-span-2">
                  <p className="text-emerald-700">{t.reservation.assignedTable}</p>
                  <p className="text-sm font-bold text-emerald-900">Table {tracked.tableNumber}</p>
                </div>
              )}
              {(tracked.reviewNote || tracked.cancellationReason) && (
                <div className="rounded-2xl border border-stone-200 bg-white p-3.5 sm:col-span-2">
                  <p className="text-[11px] font-semibold text-stone-500">Restaurant Note</p>
                  <p className="mt-0.5 text-stone-800">
                    {tracked.cancellationReason || tracked.reviewNote}
                  </p>
                </div>
              )}
            </div>

            {accessToken && (
              <div className="flex items-center gap-2 rounded-2xl border border-dashed border-stone-300 bg-stone-50 px-3.5 py-2.5 text-[11px] text-stone-600">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                <span className="truncate">
                  {t.reservation.trackingCodeLabel}:{' '}
                  <code className="font-mono font-semibold text-stone-900">{accessToken}</code>
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setTracked(null);
                  setAccessToken(null);
                  localStorage.removeItem(STORAGE_KEY);
                }}
                className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                {t.reservation.makeAnother}
              </button>

              {(tracked.status === 'PENDING' || tracked.status === 'APPROVED') && accessToken && (
                <button
                  type="button"
                  onClick={() => setShowCancelBox((v) => !v)}
                  className="rounded-xl border border-rose-200 px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                >
                  {t.reservation.cancelReservation}
                </button>
              )}
            </div>

            {showCancelBox && (
              <form onSubmit={handleCancelReservation} className="space-y-2 border-t border-stone-100 pt-3">
                <input
                  type="text"
                  required
                  minLength={3}
                  placeholder="Reason for cancellation (min 3 characters)..."
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white"
                >
                  Confirm Cancellation
                </button>
              </form>
            )}
          </section>
        ) : (
          <form
            onSubmit={handleSubmit}
            data-testid="public-reservation-form"
            className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm space-y-4"
          >
            <div className="flex items-center gap-2.5 border-b border-stone-100 pb-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
                <CalendarCheck className="h-5 w-5" />
              </div>
              <h2 className="font-display text-lg font-bold text-stone-900">
                {t.customerReservation}
              </h2>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-700">
                  {t.reservation.fullName} *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={form.customerName}
                  onChange={(e) => {
                    mutationIdRef.current = null;
                    setForm((f) => ({ ...f, customerName: e.target.value }));
                  }}
                  data-testid="reserve-name-input"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-700">
                  {t.reservation.phone} *
                </label>
                <input
                  type="tel"
                  required
                  value={form.customerPhone}
                  onChange={(e) => {
                    mutationIdRef.current = null;
                    setForm((f) => ({ ...f, customerPhone: e.target.value }));
                  }}
                  data-testid="reserve-phone-input"
                  placeholder="+977-98..."
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-700">
                  {t.reservation.date} *
                </label>
                <input
                  type="date"
                  required
                  min={getTodayDateString()}
                  value={form.reservationDate}
                  onChange={(e) => {
                    mutationIdRef.current = null;
                    setForm((f) => ({ ...f, reservationDate: e.target.value }));
                  }}
                  data-testid="reserve-date-input"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-700">
                  {t.reservation.time} *
                </label>
                <input
                  type="time"
                  required
                  value={form.reservationTime}
                  onChange={(e) => {
                    mutationIdRef.current = null;
                    setForm((f) => ({ ...f, reservationTime: e.target.value }));
                  }}
                  data-testid="reserve-time-input"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-700">
                  <span className="inline-flex items-center gap-1">
                    <Users className="h-3.5 w-3.5" /> {t.reservation.guests} *
                  </span>
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  max={50}
                  value={form.guestCount}
                  onChange={(e) => {
                    mutationIdRef.current = null;
                    setForm((f) => ({ ...f, guestCount: e.target.value }));
                  }}
                  data-testid="reserve-guests-input"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-stone-700">
                  {t.reservation.occasion}
                </label>
                <input
                  type="text"
                  value={form.occasion}
                  onChange={(e) => setForm((f) => ({ ...f, occasion: e.target.value }))}
                  placeholder={t.reservation.occasionPlaceholder}
                  data-testid="reserve-occasion-input"
                  className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-stone-700">
                {t.reservation.notes}
              </label>
              <textarea
                rows={3}
                value={form.specialNotes}
                onChange={(e) => setForm((f) => ({ ...f, specialNotes: e.target.value }))}
                placeholder={t.reservation.notesPlaceholder}
                data-testid="reserve-notes-input"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              data-testid="submit-reservation-btn"
              className="w-full rounded-2xl bg-[#1C1917] px-5 py-3 text-sm font-semibold text-amber-100 shadow-sm transition hover:bg-stone-800 disabled:opacity-60"
            >
              {submitting ? t.reservation.submitting : t.reservation.bookNow}
            </button>
          </form>
        )}
      </main>
    </div>
  );
}
