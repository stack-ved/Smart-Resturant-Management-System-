import React, { useCallback, useEffect, useState } from 'react';
import { io as createSocket } from 'socket.io-client';
import type {
  ReservationConfig,
  ReservationRecord,
  ReservationStatusHistoryEntry,
  RestaurantTable,
} from '@rms/shared';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Edit3,
  History,
  RefreshCw,
  Table2,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { offlineDb } from '../../lib/offlineDb';
import { isNetworkConnectivityError } from '../../lib/syncEngine';
import { useI18n } from '../../context/I18nContext';
import { useNetwork } from '../../context/NetworkContext';

export function AdminReservationsSection() {
  const { t } = useI18n();
  const { reportOfflineError } = useNetwork();
  const [reservations, setReservations] = useState<ReservationRecord[]>([]);
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [config, setConfig] = useState<ReservationConfig>({
    defaultDurationMinutes: 90,
    slotBufferMinutes: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Filters
  const [filterDate, setFilterDate] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterName, setFilterName] = useState('');
  const [filterPhone, setFilterPhone] = useState('');

  // Action Modals
  const [approving, setApproving] = useState<ReservationRecord | null>(null);
  const [approveTableId, setApproveTableId] = useState('');
  const [approveDuration, setApproveDuration] = useState('90');
  const [approveNote, setApproveNote] = useState('');
  const [overrideConflict, setOverrideConflict] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');

  const [rejecting, setRejecting] = useState<ReservationRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [cancelling, setCancelling] = useState<ReservationRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');

  const [reassigning, setReassigning] = useState<ReservationRecord | null>(null);
  const [reassignTableId, setReassignTableId] = useState('');

  const [editing, setEditing] = useState<ReservationRecord | null>(null);
  const [editForm, setEditForm] = useState({
    customerName: '',
    customerPhone: '',
    reservationDate: '',
    reservationTime: '',
    guestCount: '2',
    durationMinutes: '90',
    occasion: '',
    specialNotes: '',
  });

  const [historyTarget, setHistoryTarget] = useState<ReservationRecord | null>(null);
  const [historyItems, setHistoryItems] = useState<ReservationStatusHistoryEntry[]>([]);

  const eligibleTables = tables.filter((tb) => tb.isActive && tb.status !== 'MERGED' && !tb.mergedIntoTableId);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (filterDate) qs.set('date', filterDate);
      if (filterStatus) qs.set('status', filterStatus);
      if (filterName.trim()) qs.set('customerName', filterName.trim());
      if (filterPhone.trim()) qs.set('phone', filterPhone.trim());

      const [resList, tblList, cfg] = await Promise.all([
        apiRequest<{ reservations: ReservationRecord[] }>(`/api/admin/reservations?${qs.toString()}`),
        apiRequest<{ tables: RestaurantTable[] }>('/api/admin/tables'),
        apiRequest<ReservationConfig>('/api/admin/reservations/config'),
      ]);
      setReservations(resList.reservations);
      setTables(tblList.tables);
      setConfig(cfg);
      if (resList.reservations.length > 0) {
        await offlineDb.reservations.bulkPut(resList.reservations).catch(() => undefined);
      }
    } catch (err) {
      if (isNetworkConnectivityError(err) || !navigator.onLine) {
        reportOfflineError();
        const cached = await offlineDb.reservations.toArray().catch(() => [] as ReservationRecord[]);
        if (cached.length > 0) {
          setReservations(cached);
          return;
        }
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load reservations');
    } finally {
      setLoading(false);
    }
  }, [filterDate, filterStatus, filterName, filterPhone, reportOfflineError]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const socket = createSocket({ withCredentials: true });
    const reload = () => loadData();
    socket.on('reservation:created', reload);
    socket.on('reservation:updated', reload);
    socket.on('reservation:approved', reload);
    socket.on('reservation:rejected', reload);
    socket.on('reservation:cancelled', reload);
    socket.on('reservation:table-assigned', reload);
    return () => {
      socket.disconnect();
    };
  }, [loadData]);

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const updated = await apiRequest<ReservationConfig>('/api/admin/reservations/config', {
        method: 'PUT',
        body: JSON.stringify(config),
      });
      setConfig(updated);
      setFeedback('Reservation duration settings saved');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update settings');
    }
  }

  async function handleApprove(e: React.FormEvent) {
    e.preventDefault();
    if (!approving) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/reservations/${approving.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          tableId: approveTableId,
          durationMinutes: Number(approveDuration),
          note: approveNote,
          overrideConflict,
          overrideReason,
          expectedVersion: approving.version,
        }),
      });
      setApproving(null);
      setOverrideConflict(false);
      setOverrideReason('');
      setApproveNote('');
      setFeedback(`Approved ${approving.reservationNumber}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to approve reservation');
    }
  }

  async function handleReject(e: React.FormEvent) {
    e.preventDefault();
    if (!rejecting) return;
    setError(null);
    try {
      await apiRequest(`/api/admin/reservations/${rejecting.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason, expectedVersion: rejecting.version }),
      });
      setRejecting(null);
      setRejectReason('');
      setFeedback(`Rejected ${rejecting.reservationNumber}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reject reservation');
    }
  }

  async function handleCancel(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelling) return;
    setError(null);
    try {
      await apiRequest(`/api/admin/reservations/${cancelling.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason, expectedVersion: cancelling.version }),
      });
      setCancelling(null);
      setCancelReason('');
      setFeedback(`Cancelled ${cancelling.reservationNumber}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to cancel reservation');
    }
  }

  async function handleReassignTable(e: React.FormEvent) {
    e.preventDefault();
    if (!reassigning) return;
    setError(null);
    try {
      await apiRequest(`/api/admin/reservations/${reassigning.id}/table`, {
        method: 'PATCH',
        body: JSON.stringify({
          tableId: reassignTableId,
          overrideConflict,
          overrideReason,
          expectedVersion: reassigning.version,
        }),
      });
      setReassigning(null);
      setOverrideConflict(false);
      setOverrideReason('');
      setFeedback(`Updated table for ${reassigning.reservationNumber}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change table');
    }
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError(null);
    try {
      await apiRequest(`/api/admin/reservations/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          customerName: editForm.customerName,
          customerPhone: editForm.customerPhone,
          reservationDate: editForm.reservationDate,
          reservationTime: editForm.reservationTime,
          guestCount: Number(editForm.guestCount),
          durationMinutes: Number(editForm.durationMinutes),
          occasion: editForm.occasion,
          specialNotes: editForm.specialNotes,
          expectedVersion: editing.version,
        }),
      });
      setEditing(null);
      setFeedback(`Updated ${editing.reservationNumber}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update details');
    }
  }

  async function handleCheckIn(rec: ReservationRecord) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/reservations/${rec.id}/check-in`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: rec.version }),
      });
      setFeedback(`Checked in ${rec.reservationNumber} at Table ${rec.tableNumber}`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to check in customer');
    }
  }

  async function handleComplete(rec: ReservationRecord) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/reservations/${rec.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: rec.version }),
      });
      setFeedback(`Marked ${rec.reservationNumber} completed`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to complete reservation');
    }
  }

  async function openHistory(rec: ReservationRecord) {
    setError(null);
    try {
      const data = await apiRequest<{ history: ReservationStatusHistoryEntry[] }>(
        `/api/admin/reservations/${rec.id}`
      );
      setHistoryTarget(rec);
      setHistoryItems(data.history);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load history');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.reservations}</h2>
          <p className="text-xs text-stone-500">
            Review booking requests, assign tables with overlap conflict checks, and manage arrivals.
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          {feedback}
        </div>
      )}

      {/* Duration Config & Filters */}
      <div className="grid gap-4 lg:grid-cols-3">
        <form
          onSubmit={saveConfig}
          className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs space-y-2.5"
        >
          <p className="text-xs font-bold uppercase tracking-wider text-stone-600">
            Slot Duration Settings
          </p>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="block text-[11px] text-stone-500">Duration (min)</label>
              <input
                type="number"
                min={30}
                max={480}
                value={config.defaultDurationMinutes}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, defaultDurationMinutes: Number(e.target.value) }))
                }
                className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block text-[11px] text-stone-500">Buffer (min)</label>
              <input
                type="number"
                min={0}
                max={120}
                value={config.slotBufferMinutes}
                onChange={(e) =>
                  setConfig((c) => ({ ...c, slotBufferMinutes: Number(e.target.value) }))
                }
                className="mt-1 w-full rounded-lg border border-stone-300 px-2.5 py-1.5"
              />
            </div>
          </div>
          <button
            type="submit"
            className="rounded-lg bg-[#1C1917] px-3 py-1.5 text-[11px] font-semibold text-amber-100"
          >
            Save Slot Settings
          </button>
        </form>

        <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs lg:col-span-2">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-stone-600">
            Filter Reservations
          </p>
          <div className="grid gap-2 sm:grid-cols-4 text-xs">
            <input
              type="date"
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              data-testid="res-filter-date"
              className="rounded-xl border border-stone-300 px-3 py-2"
            />
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              data-testid="res-filter-status"
              className="rounded-xl border border-stone-300 px-3 py-2"
            >
              <option value="">All Statuses</option>
              <option value="PENDING">PENDING</option>
              <option value="APPROVED">APPROVED</option>
              <option value="REJECTED">REJECTED</option>
              <option value="CANCELLED">CANCELLED</option>
              <option value="COMPLETED">COMPLETED</option>
            </select>
            <input
              type="text"
              placeholder="Customer name..."
              value={filterName}
              onChange={(e) => setFilterName(e.target.value)}
              data-testid="res-filter-name"
              className="rounded-xl border border-stone-300 px-3 py-2"
            />
            <input
              type="text"
              placeholder="Phone number..."
              value={filterPhone}
              onChange={(e) => setFilterPhone(e.target.value)}
              data-testid="res-filter-phone"
              className="rounded-xl border border-stone-300 px-3 py-2"
            />
          </div>
        </div>
      </div>

      {/* Reservations List */}
      {loading ? (
        <div className="h-32 animate-pulse rounded-2xl border border-stone-200 bg-white" />
      ) : reservations.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
          No reservations match the current filters.
        </div>
      ) : (
        <div className="space-y-3">
          {reservations.map((r) => (
            <div
              key={r.id}
              data-testid={`admin-res-${r.reservationNumber}`}
              className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-amber-800">
                      {r.reservationNumber}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        r.status === 'APPROVED'
                          ? 'bg-emerald-50 text-emerald-700'
                          : r.status === 'REJECTED' || r.status === 'CANCELLED'
                            ? 'bg-rose-50 text-rose-700'
                            : r.status === 'COMPLETED'
                              ? 'bg-stone-100 text-stone-700'
                              : 'bg-amber-50 text-amber-800'
                      }`}
                    >
                      {r.status}
                    </span>
                    {r.tableNumber && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold text-sky-800">
                        <Table2 className="h-3 w-3" /> Table {r.tableNumber}
                      </span>
                    )}
                    {r.checkedInAt && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
                        <UserCheck className="h-3 w-3" /> Checked In
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm font-bold text-stone-900">
                    {r.customerName} · <span className="font-medium text-stone-600">{r.customerPhone}</span>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-stone-600">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5" /> {r.reservationDate}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" /> {r.reservationTime} ({r.durationMinutes}m)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Users className="h-3.5 w-3.5" /> {r.guestCount} guests
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {r.status === 'PENDING' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setApproving(r);
                          setApproveTableId(eligibleTables[0]?.id ?? '');
                          setApproveDuration(String(r.durationMinutes || config.defaultDurationMinutes));
                          setOverrideConflict(false);
                          setOverrideReason('');
                        }}
                        data-testid={`approve-res-${r.reservationNumber}`}
                        className="inline-flex items-center gap-1 rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRejecting(r);
                          setRejectReason('');
                        }}
                        data-testid={`reject-res-${r.reservationNumber}`}
                        className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </>
                  )}

                  {r.status === 'APPROVED' && (
                    <>
                      {!r.checkedInAt && (
                        <button
                          type="button"
                          onClick={() => handleCheckIn(r)}
                          data-testid={`checkin-res-${r.reservationNumber}`}
                          className="inline-flex items-center gap-1 rounded-xl bg-sky-700 px-3 py-1.5 text-xs font-semibold text-white"
                        >
                          <UserCheck className="h-3.5 w-3.5" /> Check In
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setReassigning(r);
                          setReassignTableId(r.tableId ?? eligibleTables[0]?.id ?? '');
                          setOverrideConflict(false);
                          setOverrideReason('');
                        }}
                        className="rounded-xl border border-stone-300 px-3 py-1.5 text-xs font-semibold text-stone-700"
                      >
                        Change Table
                      </button>
                      <button
                        type="button"
                        onClick={() => handleComplete(r)}
                        className="rounded-xl bg-[#1C1917] px-3 py-1.5 text-xs font-semibold text-amber-100"
                      >
                        Complete
                      </button>
                    </>
                  )}

                  {(r.status === 'PENDING' || r.status === 'APPROVED') && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(r);
                          setEditForm({
                            customerName: r.customerName,
                            customerPhone: r.customerPhone,
                            reservationDate: r.reservationDate,
                            reservationTime: r.reservationTime,
                            guestCount: String(r.guestCount),
                            durationMinutes: String(r.durationMinutes),
                            occasion: r.occasion,
                            specialNotes: r.specialNotes,
                          });
                        }}
                        className="inline-flex items-center gap-1 rounded-xl border border-stone-300 px-3 py-1.5 text-xs font-semibold text-stone-700"
                      >
                        <Edit3 className="h-3.5 w-3.5" /> Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCancelling(r);
                          setCancelReason('');
                        }}
                        className="rounded-xl border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700"
                      >
                        Cancel
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => openHistory(r)}
                    className="inline-flex items-center gap-1 rounded-xl border border-stone-200 px-3 py-1.5 text-xs font-semibold text-stone-600"
                  >
                    <History className="h-3.5 w-3.5" /> History
                  </button>
                </div>
              </div>

              {(r.occasion || r.specialNotes || r.reviewNote || r.cancellationReason) && (
                <div className="rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-700 space-y-0.5">
                  {r.occasion && <p><strong>Occasion:</strong> {r.occasion}</p>}
                  {r.specialNotes && <p><strong>Notes:</strong> {r.specialNotes}</p>}
                  {r.reviewNote && <p><strong>Review Note:</strong> {r.reviewNote}</p>}
                  {r.cancellationReason && (
                    <p className="text-rose-700">
                      <strong>Cancellation Reason:</strong> {r.cancellationReason}
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Approve Modal */}
      {approving && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleApprove}
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl space-y-4"
          >
            <h3 className="font-display text-lg font-bold text-stone-900">
              Approve {approving.reservationNumber}
            </h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-stone-700">Assign Table *</label>
                <select
                  required
                  value={approveTableId}
                  onChange={(e) => setApproveTableId(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2"
                >
                  {eligibleTables.map((tb) => (
                    <option key={tb.id} value={tb.id}>
                      Table {tb.tableNumber} ({tb.capacity} seats · {tb.status})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-stone-700">Duration (min)</label>
                <input
                  type="number"
                  min={30}
                  max={480}
                  value={approveDuration}
                  onChange={(e) => setApproveDuration(e.target.value)}
                  className="w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-stone-700">Approval Note</label>
                <input
                  type="text"
                  value={approveNote}
                  onChange={(e) => setApproveNote(e.target.value)}
                  placeholder="Optional welcome/seating note..."
                  className="w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>
              <label className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 p-2.5 text-amber-900">
                <input
                  type="checkbox"
                  checked={overrideConflict}
                  onChange={(e) => setOverrideConflict(e.target.checked)}
                />
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>Explicit Owner/Admin Conflict Override (logged in audit)</span>
              </label>
              {overrideConflict && (
                <input
                  type="text"
                  required
                  minLength={3}
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Mandatory override reason..."
                  className="w-full rounded-xl border border-amber-400 px-3 py-2"
                />
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setApproving(null)}
                className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-emerald-700 px-4 py-2 text-xs font-semibold text-white"
              >
                Confirm Approval
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reject Modal */}
      {rejecting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={handleReject} className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-lg font-bold text-stone-900">
              Reject {rejecting.reservationNumber}
            </h3>
            <textarea
              required
              minLength={3}
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Mandatory reason for declining..."
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejecting(null)} className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button type="submit" className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white">
                Reject Reservation
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cancel Modal */}
      {cancelling && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={handleCancel} className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-lg font-bold text-stone-900">
              Cancel {cancelling.reservationNumber}
            </h3>
            <textarea
              required
              minLength={3}
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Mandatory cancellation reason..."
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelling(null)} className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold">
                Back
              </button>
              <button type="submit" className="rounded-xl bg-rose-700 px-4 py-2 text-xs font-semibold text-white">
                Confirm Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reassign Table Modal */}
      {reassigning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={handleReassignTable} className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-lg font-bold text-stone-900">
              Change Table for {reassigning.reservationNumber}
            </h3>
            <select
              required
              value={reassignTableId}
              onChange={(e) => setReassignTableId(e.target.value)}
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
            >
              {eligibleTables.map((tb) => (
                <option key={tb.id} value={tb.id}>
                  Table {tb.tableNumber} ({tb.capacity} seats · {tb.status})
                </option>
              ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReassigning(null)} className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button type="submit" className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100">
                Save Table
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={handleEditSave} className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-lg font-bold text-stone-900">
              Edit {editing.reservationNumber}
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <input
                type="text"
                required
                value={editForm.customerName}
                onChange={(e) => setEditForm((f) => ({ ...f, customerName: e.target.value }))}
                placeholder="Customer name"
                className="rounded-xl border border-stone-300 px-3 py-2"
              />
              <input
                type="text"
                required
                value={editForm.customerPhone}
                onChange={(e) => setEditForm((f) => ({ ...f, customerPhone: e.target.value }))}
                placeholder="Phone"
                className="rounded-xl border border-stone-300 px-3 py-2"
              />
              <input
                type="date"
                required
                value={editForm.reservationDate}
                onChange={(e) => setEditForm((f) => ({ ...f, reservationDate: e.target.value }))}
                className="rounded-xl border border-stone-300 px-3 py-2"
              />
              <input
                type="time"
                required
                value={editForm.reservationTime}
                onChange={(e) => setEditForm((f) => ({ ...f, reservationTime: e.target.value }))}
                className="rounded-xl border border-stone-300 px-3 py-2"
              />
              <input
                type="number"
                min={1}
                max={50}
                value={editForm.guestCount}
                onChange={(e) => setEditForm((f) => ({ ...f, guestCount: e.target.value }))}
                className="rounded-xl border border-stone-300 px-3 py-2"
              />
              <input
                type="number"
                min={30}
                max={480}
                value={editForm.durationMinutes}
                onChange={(e) => setEditForm((f) => ({ ...f, durationMinutes: e.target.value }))}
                className="rounded-xl border border-stone-300 px-3 py-2"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold">
                Cancel
              </button>
              <button type="submit" className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100">
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* History Modal */}
      {historyTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl space-y-4">
            <h3 className="font-display text-lg font-bold text-stone-900">
              History · {historyTarget.reservationNumber}
            </h3>
            <div className="max-h-72 space-y-2 overflow-y-auto text-xs">
              {historyItems.map((h) => (
                <div key={h.id} className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                  <div className="flex justify-between font-bold text-stone-900">
                    <span>
                      {h.fromStatus ? `${h.fromStatus} → ${h.toStatus}` : h.toStatus}
                    </span>
                    <span className="text-[10px] font-normal text-stone-500">
                      {new Date(h.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <p className="text-stone-600">
                    By {h.actorName || h.actorType} · {h.note}
                  </p>
                </div>
              ))}
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setHistoryTarget(null)}
                className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
