import { useCallback, useEffect, useState } from 'react';
import {
  STANDARD_INGREDIENT_UNITS,
  type IngredientRecord,
  type InventoryMovementRecord,
  type InventoryMovementType,
  type LowStockAlertRecord,
} from '@rms/shared';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  CheckCircle2,
  Edit3,
  History,
  Package,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { offlineDb } from '../../lib/offlineDb';
import { isNetworkConnectivityError } from '../../lib/syncEngine';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/I18nContext';
import { useNetwork } from '../../context/NetworkContext';

interface InventoryPayload {
  ingredients: IngredientRecord[];
  activeAlerts: LowStockAlertRecord[];
  alerts: LowStockAlertRecord[];
  movements: InventoryMovementRecord[];
  lowStockCount: number;
}

export function AdminInventorySection() {
  const { language, t } = useI18n();
  const { session } = useAuth();
  const { isOnline, enqueueMutation, reportOfflineError } = useNetwork();
  const [data, setData] = useState<InventoryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<'items' | 'alerts' | 'history'>('items');
  const [search, setSearch] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);

  // Add / Edit modal
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<IngredientRecord | null>(null);
  const [nameEn, setNameEn] = useState('');
  const [nameNe, setNameNe] = useState('');
  const [unitPreset, setUnitPreset] = useState<string>('kg');
  const [customUnit, setCustomUnit] = useState('');
  const [currentQuantity, setCurrentQuantity] = useState('0');
  const [minThreshold, setMinThreshold] = useState('5');
  const [notes, setNotes] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [formSaving, setFormSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Stock adjustment modal
  const [adjusting, setAdjusting] = useState<IngredientRecord | null>(null);
  const [movementType, setMovementType] = useState<InventoryMovementType>('ADDITION');
  const [adjustQty, setAdjustQty] = useState('1');
  const [adjustReason, setAdjustReason] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);
  const [adjustError, setAdjustError] = useState<string | null>(null);

  const loadInventory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<InventoryPayload>('/api/admin/inventory');
      setData(res);
      await Promise.all([
        res.ingredients.length > 0 ? offlineDb.inventory.bulkPut(res.ingredients).catch(() => undefined) : Promise.resolve(),
        res.movements.length > 0 ? offlineDb.inventoryMovements.bulkPut(res.movements).catch(() => undefined) : Promise.resolve(),
      ]);
    } catch (err) {
      if (isNetworkConnectivityError(err) || !navigator.onLine) {
        reportOfflineError();
        const [cachedIngs, cachedMoves] = await Promise.all([
          offlineDb.inventory.toArray().catch(() => [] as IngredientRecord[]),
          offlineDb.inventoryMovements.reverse().sortBy('createdAt').catch(() => [] as InventoryMovementRecord[]),
        ]);
        if (cachedIngs.length > 0) {
          setData({
            ingredients: cachedIngs,
            activeAlerts: [],
            alerts: [],
            movements: cachedMoves.reverse(),
            lowStockCount: cachedIngs.filter((i) => i.isLowStock).length,
          });
          return;
        }
      }
      setError(err instanceof ApiError ? err.message : 'Failed to load inventory');
    } finally {
      setLoading(false);
    }
  }, [reportOfflineError]);

  useEffect(() => {
    loadInventory();
    function onSyncApplied() {
      void loadInventory();
    }
    window.addEventListener('rms:sync-applied', onSyncApplied);
    return () => window.removeEventListener('rms:sync-applied', onSyncApplied);
  }, [loadInventory]);

  function openCreateModal() {
    setEditing(null);
    setNameEn('');
    setNameNe('');
    setUnitPreset('kg');
    setCustomUnit('');
    setCurrentQuantity('0');
    setMinThreshold('5');
    setNotes('');
    setIsActive(true);
    setFormError(null);
    setShowForm(true);
  }

  function openEditModal(ing: IngredientRecord) {
    setEditing(ing);
    setNameEn(ing.nameEn);
    setNameNe(ing.nameNe);
    const isStandard = (STANDARD_INGREDIENT_UNITS as readonly string[]).includes(ing.unit);
    setUnitPreset(isStandard ? ing.unit : 'CUSTOM');
    setCustomUnit(isStandard ? '' : ing.unit);
    setCurrentQuantity(String(ing.currentQuantity));
    setMinThreshold(String(ing.minThreshold));
    setNotes(ing.notes);
    setIsActive(ing.isActive);
    setFormError(null);
    setShowForm(true);
  }

  function openAdjustModal(ing: IngredientRecord, defaultType: InventoryMovementType = 'ADDITION') {
    setAdjusting(ing);
    setMovementType(defaultType);
    setAdjustQty(defaultType === 'CORRECTION' ? String(ing.currentQuantity) : '1');
    setAdjustReason('');
    setAdjustError(null);
  }

  async function handleSaveIngredient(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const resolvedUnit = unitPreset === 'CUSTOM' ? customUnit.trim() : unitPreset;
    if (!resolvedUnit) {
      setFormError('Unit is required');
      return;
    }

    setFormSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/admin/inventory/ingredients/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            nameEn: nameEn.trim(),
            nameNe: nameNe.trim(),
            unit: resolvedUnit,
            minThreshold: Number(minThreshold),
            isActive,
            notes: notes.trim(),
            expectedVersion: editing.version,
          }),
        });
      } else {
        await apiRequest('/api/admin/inventory/ingredients', {
          method: 'POST',
          body: JSON.stringify({
            nameEn: nameEn.trim(),
            nameNe: nameNe.trim(),
            unit: resolvedUnit,
            currentQuantity: Number(currentQuantity),
            minThreshold: Number(minThreshold),
            isActive,
            notes: notes.trim(),
          }),
        });
      }
      setShowForm(false);
      await loadInventory();
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Failed to save ingredient');
    } finally {
      setFormSaving(false);
    }
  }

  async function handleAdjustStock(e: React.FormEvent) {
    e.preventDefault();
    if (!adjusting) return;
    setAdjustError(null);

    const qty = Number(adjustQty);
    if (Number.isNaN(qty) || qty < 0) {
      setAdjustError('Please enter a valid non-negative quantity');
      return;
    }
    if (movementType === 'REDUCTION' && adjusting.currentQuantity - qty < 0) {
      setAdjustError(`Cannot reduce stock below 0 (available: ${adjusting.currentQuantity} ${adjusting.unit})`);
      return;
    }

    const mutationId = crypto.randomUUID();
    const adjustPayload = {
      movementType,
      quantity: qty,
      reason: adjustReason.trim(),
      clientMutationId: mutationId,
      expectedVersion: adjusting.version,
    };

    if (!isOnline || !navigator.onLine) {
      await enqueueMutation({
        clientMutationId: mutationId,
        entityType: 'ingredient',
        entityId: adjusting.id,
        operation: 'INVENTORY_ADJUST',
        payload: adjustPayload,
        actorType: 'STAFF',
        actorId: session?.staff?.id ?? null,
        actorRole: session?.staff?.role ?? null,
        expectedVersion: adjusting.version,
      });
      setAdjusting(null);
      return;
    }

    setAdjustSaving(true);
    try {
      await apiRequest(`/api/admin/inventory/ingredients/${adjusting.id}/adjust`, {
        method: 'POST',
        body: JSON.stringify(adjustPayload),
      });
      setAdjusting(null);
      await loadInventory();
    } catch (err) {
      if (isNetworkConnectivityError(err)) {
        reportOfflineError();
        await enqueueMutation({
          clientMutationId: mutationId,
          entityType: 'ingredient',
          entityId: adjusting.id,
          operation: 'INVENTORY_ADJUST',
          payload: adjustPayload,
          actorType: 'STAFF',
          actorId: session?.staff.id ?? null,
          actorRole: session?.staff.role ?? null,
          expectedVersion: adjusting.version,
        });
        setAdjusting(null);
        return;
      }
      setAdjustError(err instanceof ApiError ? err.message : 'Failed to adjust stock');
    } finally {
      setAdjustSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-20 animate-pulse rounded-2xl bg-white" />
        <div className="h-64 animate-pulse rounded-2xl bg-white" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
        <p>{error ?? 'Unable to load inventory'}</p>
        <button
          type="button"
          onClick={loadInventory}
          className="mt-3 rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white"
        >
          Retry
        </button>
      </div>
    );
  }

  const filteredIngredients = data.ingredients.filter((ing) => {
    if (lowStockOnly && !ing.isLowStock) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        ing.nameEn.toLowerCase().includes(q) ||
        ing.nameNe.toLowerCase().includes(q) ||
        ing.unit.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-6" data-testid="admin-inventory-section">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-stone-900">
            {t.inventorySection.title}
          </h1>
          <p className="mt-1 text-xs text-stone-500">{t.inventorySection.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          data-testid="add-ingredient-btn"
          className="inline-flex items-center gap-2 rounded-xl bg-[#1C1917] px-4 py-2.5 text-xs font-semibold text-amber-100 shadow-xs hover:bg-stone-800"
        >
          <Plus className="h-4 w-4" />
          {t.inventorySection.addIngredient}
        </button>
      </div>

      {data.activeAlerts.length > 0 && (
        <div
          data-testid="inventory-low-stock-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-900"
        >
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
            <div>
              <p className="font-bold">
                {t.inventorySection.lowStockBanner} ({data.activeAlerts.length})
              </p>
              <p className="text-[11px] text-rose-700">
                {data.activeAlerts
                  .slice(0, 4)
                  .map((a) => `${a.ingredientNameEn} (${a.currentQuantity}/${a.thresholdQuantity} ${a.unit})`)
                  .join(' · ')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSubTab('alerts')}
            className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 font-semibold text-rose-800 hover:bg-rose-100"
          >
            View Alerts
          </button>
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex rounded-xl border border-stone-200 bg-white p-1">
          <button
            type="button"
            onClick={() => setSubTab('items')}
            data-testid="inv-tab-items"
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              subTab === 'items' ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600'
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            Ingredients ({data.ingredients.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('alerts')}
            data-testid="inv-tab-alerts"
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              subTab === 'alerts' ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            {t.inventorySection.activeAlerts} ({data.activeAlerts.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('history')}
            data-testid="inv-tab-history"
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
              subTab === 'history' ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            {t.inventorySection.history} ({data.movements.length})
          </button>
        </div>

        {subTab === 'items' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ingredients..."
                className="rounded-xl border border-stone-200 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-amber-600 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setLowStockOnly((v) => !v)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                lowStockOnly
                  ? 'border-rose-300 bg-rose-50 text-rose-800'
                  : 'border-stone-200 bg-white text-stone-700'
              }`}
            >
              Low Stock Only
            </button>
          </div>
        )}
      </div>

      {subTab === 'items' && (
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs">
          {filteredIngredients.length === 0 ? (
            <div className="p-10 text-center text-xs text-stone-500">
              No ingredients found. Add ingredients to start tracking stock manually.
            </div>
          ) : (
            <div className="divide-y divide-stone-100">
              {filteredIngredients.map((ing) => {
                const displayName = language === 'ne' && ing.nameNe ? ing.nameNe : ing.nameEn;
                return (
                  <div
                    key={ing.id}
                    data-testid={`ingredient-row-${ing.nameEn}`}
                    className="flex flex-wrap items-center justify-between gap-4 p-4"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-bold text-stone-900">{displayName}</p>
                        {ing.nameNe && language === 'en' && (
                          <span className="text-xs text-stone-500">({ing.nameNe})</span>
                        )}
                        {!ing.isActive ? (
                          <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-bold text-stone-500">
                            {t.disabled}
                          </span>
                        ) : ing.isLowStock ? (
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                            {t.inventorySection.lowStockBadge}
                          </span>
                        ) : (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                            {t.inventorySection.healthyBadge}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-stone-600">
                        <span className="font-semibold text-stone-900">
                          {ing.currentQuantity} {ing.unit}
                        </span>{' '}
                        · Threshold: {ing.minThreshold} {ing.unit}
                        {ing.notes ? ` · ${ing.notes}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openAdjustModal(ing, 'ADDITION')}
                        data-testid={`adjust-stock-btn-${ing.nameEn}`}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 border border-amber-200 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        {t.inventorySection.adjustStock}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditModal(ing)}
                        data-testid={`edit-ingredient-btn-${ing.nameEn}`}
                        className="inline-flex items-center gap-1 rounded-xl border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        {t.edit}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'alerts' && (
        <div className="space-y-3">
          {data.alerts.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-8 text-center text-xs text-stone-500">
              No low-stock alert events recorded yet.
            </div>
          ) : (
            data.alerts.map((al) => (
              <div
                key={al.id}
                className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 text-xs ${
                  al.status === 'ACTIVE'
                    ? 'border-rose-200 bg-rose-50/70 text-rose-900'
                    : 'border-stone-200 bg-white text-stone-700'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  {al.status === 'ACTIVE' ? (
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  )}
                  <div>
                    <p className="font-bold">
                      {language === 'ne' && al.ingredientNameNe
                        ? al.ingredientNameNe
                        : al.ingredientNameEn}{' '}
                      ({al.status})
                    </p>
                    <p className="text-[11px]">
                      Triggered at {al.triggeredQuantity} {al.unit} (threshold {al.thresholdQuantity}{' '}
                      {al.unit}) · Current: {al.currentQuantity} {al.unit}
                    </p>
                    <p className="text-[10px] opacity-75">
                      Triggered: {new Date(al.triggeredAt).toLocaleString()}
                      {al.resolvedAt ? ` · Resolved: ${new Date(al.resolvedAt).toLocaleString()}` : ''}
                    </p>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'history' && (
        <div className="overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xs">
          {data.movements.length === 0 ? (
            <div className="p-8 text-center text-xs text-stone-500">
              No stock movements recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-stone-100">
              {data.movements.map((mov) => (
                <div key={mov.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                  <div className="flex items-start gap-2.5">
                    {mov.deltaQuantity >= 0 ? (
                      <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                    ) : (
                      <ArrowDownCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                    )}
                    <div>
                      <p className="font-bold text-stone-900">
                        {mov.ingredientNameEn} · {mov.movementType} (
                        {mov.deltaQuantity >= 0 ? `+${mov.deltaQuantity}` : mov.deltaQuantity}{' '}
                        {mov.unit})
                      </p>
                      <p className="text-[11px] text-stone-600">
                        {mov.previousQuantity} → {mov.newQuantity} {mov.unit} · Reason: {mov.reason}
                      </p>
                    </div>
                  </div>
                  <div className="text-right text-[11px] text-stone-500">
                    <p className="font-semibold text-stone-700">{mov.actorStaffName ?? 'Staff'}</p>
                    <p>{new Date(mov.createdAt).toLocaleString()}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create / Edit Ingredient Modal */}
      {showForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4">
          <div className="w-full max-w-md rounded-3xl border border-stone-200 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <h2 className="font-display text-lg font-bold text-stone-900">
                {editing ? `Edit ${editing.nameEn}` : t.inventorySection.addIngredient}
              </h2>
              <button type="button" onClick={() => setShowForm(false)} className="text-stone-400">
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSaveIngredient} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-stone-700">
                  {t.inventorySection.nameEn}
                </label>
                <input
                  type="text"
                  value={nameEn}
                  onChange={(e) => setNameEn(e.target.value)}
                  required
                  data-testid="ingredient-name-en"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-stone-700">
                  {t.inventorySection.nameNe}
                </label>
                <input
                  type="text"
                  value={nameNe}
                  onChange={(e) => setNameNe(e.target.value)}
                  data-testid="ingredient-name-ne"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-stone-700">
                    {t.inventorySection.unit}
                  </label>
                  <select
                    value={unitPreset}
                    onChange={(e) => setUnitPreset(e.target.value)}
                    data-testid="ingredient-unit-select"
                    className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                  >
                    {STANDARD_INGREDIENT_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                    <option value="CUSTOM">{t.inventorySection.customUnit}</option>
                  </select>
                </div>

                {unitPreset === 'CUSTOM' && (
                  <div>
                    <label className="block font-semibold text-stone-700">
                      {t.inventorySection.customUnit}
                    </label>
                    <input
                      type="text"
                      value={customUnit}
                      onChange={(e) => setCustomUnit(e.target.value)}
                      required
                      className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                    />
                  </div>
                )}

                <div>
                  <label className="block font-semibold text-stone-700">
                    {t.inventorySection.minThreshold}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={minThreshold}
                    onChange={(e) => setMinThreshold(e.target.value)}
                    required
                    data-testid="ingredient-threshold"
                    className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                  />
                </div>
              </div>

              {!editing && (
                <div>
                  <label className="block font-semibold text-stone-700">
                    {t.inventorySection.currentStock}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={currentQuantity}
                    onChange={(e) => setCurrentQuantity(e.target.value)}
                    required
                    data-testid="ingredient-initial-qty"
                    className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                  />
                </div>
              )}

              <div>
                <label className="block font-semibold text-stone-700">Notes</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>

              <label className="flex items-center gap-2 font-semibold text-stone-700">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                />
                {t.active}
              </label>

              {formError && (
                <p className="rounded-xl bg-rose-50 p-2.5 text-rose-700">{formError}</p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="rounded-xl border border-stone-300 px-4 py-2 font-semibold text-stone-700"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={formSaving}
                  data-testid="save-ingredient-btn"
                  className="rounded-xl bg-[#1C1917] px-4 py-2 font-semibold text-amber-100"
                >
                  {formSaving ? t.saving : t.saveChanges}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Stock Adjustment Modal */}
      {adjusting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4">
          <div className="w-full max-w-md rounded-3xl border border-stone-200 bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                  {adjusting.nameEn}
                </p>
                <h2 className="font-display text-lg font-bold text-stone-900">
                  {t.inventorySection.adjustStock}
                </h2>
              </div>
              <button type="button" onClick={() => setAdjusting(null)} className="text-stone-400">
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleAdjustStock} className="mt-4 space-y-3 text-xs">
              <p className="rounded-xl bg-stone-50 px-3 py-2 text-stone-600">
                Current stock:{' '}
                <strong className="text-stone-900">
                  {adjusting.currentQuantity} {adjusting.unit}
                </strong>{' '}
                (Threshold: {adjusting.minThreshold} {adjusting.unit})
              </p>

              <div className="grid grid-cols-3 gap-1.5">
                {(['ADDITION', 'REDUCTION', 'CORRECTION'] as const).map((mt) => (
                  <button
                    key={mt}
                    type="button"
                    onClick={() => {
                      setMovementType(mt);
                      if (mt === 'CORRECTION') setAdjustQty(String(adjusting.currentQuantity));
                    }}
                    data-testid={`movement-type-${mt}`}
                    className={`rounded-xl border px-2 py-2 font-semibold ${
                      movementType === mt
                        ? 'border-[#1C1917] bg-[#1C1917] text-amber-100'
                        : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    {mt === 'ADDITION'
                      ? t.inventorySection.addition
                      : mt === 'REDUCTION'
                        ? t.inventorySection.reduction
                        : t.inventorySection.correction}
                  </button>
                ))}
              </div>

              <div>
                <label className="block font-semibold text-stone-700">
                  {movementType === 'CORRECTION'
                    ? `Target Quantity (${adjusting.unit})`
                    : `${t.inventorySection.quantity} (${adjusting.unit})`}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={adjustQty}
                  onChange={(e) => setAdjustQty(e.target.value)}
                  required
                  data-testid="adjust-qty-input"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold text-stone-700">
                  {t.inventorySection.reason}
                </label>
                <input
                  type="text"
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="Restocked supplier delivery, kitchen spoilage, audit count..."
                  required
                  data-testid="adjust-reason-input"
                  className="mt-1 w-full rounded-xl border border-stone-300 px-3 py-2"
                />
              </div>

              {adjustError && (
                <p className="rounded-xl bg-rose-50 p-2.5 text-rose-700" data-testid="adjust-error">
                  {adjustError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAdjusting(null)}
                  className="rounded-xl border border-stone-300 px-4 py-2 font-semibold text-stone-700"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={adjustSaving}
                  data-testid="submit-adjust-stock-btn"
                  className="rounded-xl bg-[#1C1917] px-4 py-2 font-semibold text-amber-100"
                >
                  {adjustSaving ? t.saving : t.confirm}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
