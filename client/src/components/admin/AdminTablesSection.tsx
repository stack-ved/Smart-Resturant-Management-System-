import React, { useEffect, useState } from 'react';
import type { RestaurantTable } from '@rms/shared';
import { Edit3, GitMerge, Plus, Power, QrCode, Unlink } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';

interface Props {
  onOpenQr: (tableId: string) => void;
}

export function AdminTablesSection({ onOpenQr }: Props) {
  const { t } = useI18n();
  const [tables, setTables] = useState<RestaurantTable[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({ tableNumber: '', label: '', capacity: '4' });

  const [editing, setEditing] = useState<RestaurantTable | null>(null);
  const [editForm, setEditForm] = useState({
    tableNumber: '',
    label: '',
    capacity: '4',
    status: 'AVAILABLE' as 'AVAILABLE' | 'OCCUPIED' | 'RESERVED',
  });

  const [showMerge, setShowMerge] = useState(false);
  const [mergeParentId, setMergeParentId] = useState('');
  const [mergeChildIds, setMergeChildIds] = useState<string[]>([]);

  async function loadTables() {
    setLoading(true);
    try {
      const res = await apiRequest<{ tables: RestaurantTable[] }>('/api/admin/tables');
      setTables(res.tables);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load tables');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTables();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/tables', {
        method: 'POST',
        body: JSON.stringify({
          tableNumber: createForm.tableNumber,
          label: createForm.label,
          capacity: Number(createForm.capacity),
        }),
      });
      setCreateForm({ tableNumber: '', label: '', capacity: '4' });
      setShowCreate(false);
      setFeedback('Table created with secure QR code');
      await loadTables();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create table');
    }
  }

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/tables/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          tableNumber: editForm.tableNumber,
          label: editForm.label,
          capacity: Number(editForm.capacity),
          status: editing.status === 'MERGED' ? undefined : editForm.status,
        }),
      });
      setEditing(null);
      setFeedback('Table updated');
      await loadTables();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update table');
    }
  }

  async function handleToggleActive(table: RestaurantTable) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/tables/${table.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !table.isActive }),
      });
      setFeedback(table.isActive ? `Table ${table.tableNumber} deactivated` : `Table ${table.tableNumber} activated`);
      await loadTables();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update table status');
    }
  }

  async function handleMerge(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ tables: RestaurantTable[] }>('/api/admin/tables/merge', {
        method: 'POST',
        body: JSON.stringify({
          parentTableId: mergeParentId,
          childTableIds: mergeChildIds,
        }),
      });
      setTables(res.tables);
      setShowMerge(false);
      setMergeParentId('');
      setMergeChildIds([]);
      setFeedback('Tables merged successfully');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to merge tables');
    }
  }

  async function handleSeparate(parentId: string) {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ tables: RestaurantTable[] }>(
        `/api/admin/tables/${parentId}/separate`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setTables(res.tables);
      setFeedback('Merged tables separated');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to separate tables');
    }
  }

  const eligibleParents = tables.filter((tb) => tb.isActive && tb.status !== 'MERGED' && !tb.mergedIntoTableId);
  const eligibleChildren = tables.filter(
    (tb) =>
      tb.isActive &&
      tb.id !== mergeParentId &&
      tb.status !== 'MERGED' &&
      !tb.mergedIntoTableId &&
      tb.mergedChildren.length === 0
  );

  const statusColors: Record<RestaurantTable['status'], string> = {
    AVAILABLE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    OCCUPIED: 'bg-amber-50 text-amber-800 border-amber-200',
    RESERVED: 'bg-sky-50 text-sky-700 border-sky-200',
    MERGED: 'bg-purple-50 text-purple-700 border-purple-200',
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.tables}</h2>
          <p className="text-xs text-stone-500">
            Create tables, manage occupancy &amp; merging, and inspect secure QR assignments.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setShowMerge((v) => !v);
              setMergeParentId(eligibleParents[0]?.id ?? '');
              setMergeChildIds([]);
            }}
            disabled={eligibleParents.length < 2}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 transition hover:bg-stone-50 disabled:opacity-40"
            data-testid="open-merge-tables-btn"
          >
            <GitMerge className="h-4 w-4 text-purple-700" />
            {t.mergeTables}
          </button>
          <button
            type="button"
            onClick={() => setShowCreate((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100 transition hover:bg-stone-800"
            data-testid="open-create-table-btn"
          >
            <Plus className="h-4 w-4" />
            {t.addTable}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-700">
          {feedback}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 space-y-4"
        >
          <h3 className="text-sm font-bold text-stone-900">{t.addTable}</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              placeholder={t.tableNumber}
              value={createForm.tableNumber}
              onChange={(e) => setCreateForm({ ...createForm, tableNumber: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-table-number"
            />
            <input
              type="text"
              placeholder={t.tableLabel}
              value={createForm.label}
              onChange={(e) => setCreateForm({ ...createForm, label: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-table-label"
            />
            <input
              type="number"
              min={1}
              max={50}
              required
              placeholder={t.capacity}
              value={createForm.capacity}
              onChange={(e) => setCreateForm({ ...createForm, capacity: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-table-capacity"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-600"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
              data-testid="create-table-submit"
            >
              {t.create}
            </button>
          </div>
        </form>
      )}

      {showMerge && (
        <form
          onSubmit={handleMerge}
          className="rounded-2xl border border-purple-200 bg-purple-50/40 p-5 space-y-4"
        >
          <h3 className="text-sm font-bold text-stone-900">{t.mergeTables}</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-stone-700">
                Primary (Parent) Table
              </label>
              <select
                value={mergeParentId}
                onChange={(e) => {
                  const next = e.target.value;
                  setMergeParentId(next);
                  setMergeChildIds((prev) => prev.filter((id) => id !== next));
                }}
                className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              >
                {eligibleParents.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    Table {tb.tableNumber} {tb.label ? `(${tb.label})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-stone-700">
                Tables to Merge Into Parent
              </label>
              <div className="flex flex-wrap gap-2">
                {eligibleChildren.map((child) => {
                  const selected = mergeChildIds.includes(child.id);
                  return (
                    <button
                      key={child.id}
                      type="button"
                      onClick={() =>
                        setMergeChildIds((prev) =>
                          selected ? prev.filter((id) => id !== child.id) : [...prev, child.id]
                        )
                      }
                      className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                        selected
                          ? 'border-purple-600 bg-purple-600 text-white'
                          : 'border-stone-300 bg-white text-stone-700'
                      }`}
                    >
                      Table {child.tableNumber}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowMerge(false)}
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-600"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={!mergeParentId || mergeChildIds.length === 0}
              className="rounded-xl bg-purple-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
            >
              {t.mergeTables}
            </button>
          </div>
        </form>
      )}

      {editing && (
        <form
          onSubmit={handleUpdate}
          className="rounded-2xl border border-stone-300 bg-white p-5 shadow-sm space-y-3"
        >
          <h3 className="text-sm font-bold text-stone-900">Edit Table {editing.tableNumber}</h3>
          <div className="grid gap-3 sm:grid-cols-4">
            <input
              type="text"
              required
              value={editForm.tableNumber}
              onChange={(e) => setEditForm({ ...editForm, tableNumber: e.target.value })}
              className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              value={editForm.label}
              onChange={(e) => setEditForm({ ...editForm, label: e.target.value })}
              className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
              placeholder={t.tableLabel}
            />
            <input
              type="number"
              min={1}
              max={50}
              required
              value={editForm.capacity}
              onChange={(e) => setEditForm({ ...editForm, capacity: e.target.value })}
              className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
            />
            <select
              value={editForm.status}
              disabled={editing.status === 'MERGED'}
              onChange={(e) =>
                setEditForm({
                  ...editForm,
                  status: e.target.value as 'AVAILABLE' | 'OCCUPIED' | 'RESERVED',
                })
              }
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm disabled:bg-stone-100"
            >
              <option value="AVAILABLE">{t.tableStatus.AVAILABLE}</option>
              <option value="OCCUPIED">{t.tableStatus.OCCUPIED}</option>
              <option value="RESERVED">{t.tableStatus.RESERVED}</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="rounded-xl border border-stone-300 px-3 py-1.5 text-xs font-semibold text-stone-600"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-semibold text-amber-100"
            >
              {t.saveChanges}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-500">Loading tables...</div>
      ) : tables.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
          <p className="font-display text-xl font-bold text-stone-800">No tables configured yet</p>
          <p className="mt-1 text-xs text-stone-500">
            Add your dining tables to automatically generate secure, printable QR codes.
          </p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((table) => (
            <div
              key={table.id}
              className={`flex flex-col justify-between rounded-2xl border bg-white p-4 shadow-xs ${
                table.isActive ? 'border-stone-200' : 'border-stone-200 bg-stone-50/70 opacity-75'
              }`}
              data-testid={`table-card-${table.tableNumber}`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-display text-2xl font-bold text-stone-900">
                      Table {table.tableNumber}
                    </p>
                    <p className="text-xs text-stone-500">
                      {table.label || 'Main Dining'} · {table.capacity} {t.capacity}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        statusColors[table.status]
                      }`}
                    >
                      {t.tableStatus[table.status]}
                    </span>
                    {!table.isActive && (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                        {t.inactive}
                      </span>
                    )}
                  </div>
                </div>

                {table.mergedIntoTableNumber && (
                  <p className="mt-2 rounded-lg bg-purple-50 px-2.5 py-1 text-xs font-medium text-purple-800">
                    Merged into Table {table.mergedIntoTableNumber}
                  </p>
                )}

                {table.mergedChildren.length > 0 && (
                  <p className="mt-2 rounded-lg bg-purple-50 px-2.5 py-1 text-xs font-medium text-purple-800">
                    Combined with:{' '}
                    {table.mergedChildren.map((c) => `Table ${c.tableNumber}`).join(', ')}
                  </p>
                )}

                {table.upcomingReservation && (
                  <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900">
                    Upcoming: {table.upcomingReservation.reservationNumber} ·{' '}
                    {table.upcomingReservation.customerName} ({table.upcomingReservation.reservationDate}{' '}
                    {table.upcomingReservation.reservationTime})
                  </p>
                )}
              </div>

              <div className="mt-4 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
                <button
                  type="button"
                  onClick={() => onOpenQr(table.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  QR
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(table);
                    setEditForm({
                      tableNumber: table.tableNumber,
                      label: table.label,
                      capacity: String(table.capacity),
                      status:
                        table.status === 'MERGED' ? 'AVAILABLE' : table.status,
                    });
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                >
                  <Edit3 className="h-3 w-3" />
                  {t.edit}
                </button>
                {table.mergedChildren.length > 0 && (
                  <button
                    type="button"
                    onClick={() => handleSeparate(table.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-1 text-xs font-semibold text-purple-800 hover:bg-purple-100"
                  >
                    <Unlink className="h-3 w-3" />
                    {t.separateTables}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleToggleActive(table)}
                  className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100"
                >
                  <Power className="h-3 w-3" />
                  {table.isActive ? 'Deactivate' : 'Activate'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
