import React, { useCallback, useEffect, useState } from 'react';
import {
  SpiceLevelSchema,
  type FoodCategory,
  type MenuItem,
  type SpiceLevel,
} from '@rms/shared';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Edit3,
  ImagePlus,
  Plus,
  Search,
  Trash2,
  Utensils,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';

interface EditableSize {
  nameEn: string;
  nameNe: string;
  priceDelta: string;
  isDefault: boolean;
}

interface EditableAddon {
  groupNameEn: string;
  groupNameNe: string;
  nameEn: string;
  nameNe: string;
  price: string;
  isAvailable: boolean;
}

const ALL_SPICE_LEVELS = SpiceLevelSchema.options;

export function AdminMenuSection() {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'items' | 'categories'>('items');
  const [categories, setCategories] = useState<FoodCategory[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterCategoryId, setFilterCategoryId] = useState<string>('ALL');

  // Category Form State
  const [showCatForm, setShowCatForm] = useState(false);
  const [editingCat, setEditingCat] = useState<FoodCategory | null>(null);
  const [catForm, setCatForm] = useState({
    nameEn: '',
    nameNe: '',
    descriptionEn: '',
    descriptionNe: '',
    imageUrl: '' as string | null,
    isActive: true,
  });

  // Item Form State
  const [showItemForm, setShowItemForm] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItem | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [itemForm, setItemForm] = useState({
    categoryId: '',
    nameEn: '',
    nameNe: '',
    descriptionEn: '',
    descriptionNe: '',
    basePrice: '',
    imageUrl: '' as string | null,
    prepTimeMinutes: '15',
    spiceEnabled: true,
    allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'] as SpiceLevel[],
    isAvailable: true,
    isActive: true,
    sizes: [] as EditableSize[],
    addons: [] as EditableAddon[],
  });

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, itemRes] = await Promise.all([
        apiRequest<{ categories: FoodCategory[] }>('/api/admin/menu/categories'),
        apiRequest<{ items: MenuItem[] }>('/api/admin/menu/items?includeArchived=1'),
      ]);
      setCategories(catRes.categories);
      setItems(itemRes.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load menu data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function uploadPhoto(file: File, type: 'menu' | 'categories'): Promise<string> {
    const fd = new FormData();
    fd.append('image', file);
    const res = await apiRequest<{ imageUrl: string }>(
      `/api/admin/menu/upload-image?type=${type}`,
      { method: 'POST', body: fd }
    );
    return res.imageUrl;
  }

  // --- Category handlers ---
  function openNewCategory() {
    setEditingCat(null);
    setCatForm({
      nameEn: '',
      nameNe: '',
      descriptionEn: '',
      descriptionNe: '',
      imageUrl: null,
      isActive: true,
    });
    setShowCatForm(true);
  }

  function openEditCategory(cat: FoodCategory) {
    setEditingCat(cat);
    setCatForm({
      nameEn: cat.nameEn,
      nameNe: cat.nameNe,
      descriptionEn: cat.descriptionEn,
      descriptionNe: cat.descriptionNe,
      imageUrl: cat.imageUrl,
      isActive: cat.isActive,
    });
    setShowCatForm(true);
  }

  async function handleSaveCategory(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      if (editingCat) {
        await apiRequest(`/api/admin/menu/categories/${editingCat.id}`, {
          method: 'PATCH',
          body: JSON.stringify(catForm),
        });
        setFeedback('Category updated');
      } else {
        await apiRequest('/api/admin/menu/categories', {
          method: 'POST',
          body: JSON.stringify({ ...catForm, sortOrder: categories.length }),
        });
        setFeedback('Category created');
      }
      setShowCatForm(false);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save category');
    }
  }

  async function handleMoveCategory(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= categories.length) return;
    const reordered = [...categories];
    const [moved] = reordered.splice(idx, 1);
    reordered.splice(target, 0, moved);
    setCategories(reordered);
    try {
      await apiRequest('/api/admin/menu/categories/reorder', {
        method: 'POST',
        body: JSON.stringify({ orderedIds: reordered.map((c) => c.id) }),
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reorder categories');
      await loadData();
    }
  }

  async function handleDeleteCategory(cat: FoodCategory) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/menu/categories/${cat.id}`, { method: 'DELETE' });
      setFeedback(`Category "${cat.nameEn}" deleted`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete category');
    }
  }

  // --- Menu Item handlers ---
  function openNewItem() {
    setEditingItem(null);
    setItemForm({
      categoryId: categories[0]?.id ?? '',
      nameEn: '',
      nameNe: '',
      descriptionEn: '',
      descriptionNe: '',
      basePrice: '',
      imageUrl: null,
      prepTimeMinutes: '15',
      spiceEnabled: true,
      allowedSpiceLevels: ['MILD', 'MEDIUM', 'HOT'],
      isAvailable: true,
      isActive: true,
      sizes: [],
      addons: [],
    });
    setShowItemForm(true);
  }

  function openEditItem(item: MenuItem) {
    setEditingItem(item);
    setItemForm({
      categoryId: item.categoryId,
      nameEn: item.nameEn,
      nameNe: item.nameNe,
      descriptionEn: item.descriptionEn,
      descriptionNe: item.descriptionNe,
      basePrice: String(item.basePrice),
      imageUrl: item.imageUrl,
      prepTimeMinutes: String(item.prepTimeMinutes),
      spiceEnabled: item.spiceEnabled,
      allowedSpiceLevels: item.allowedSpiceLevels,
      isAvailable: item.isAvailable,
      isActive: item.isActive,
      sizes: item.sizes.map((s) => ({
        nameEn: s.nameEn,
        nameNe: s.nameNe,
        priceDelta: String(s.priceDelta),
        isDefault: s.isDefault,
      })),
      addons: item.addons.map((a) => ({
        groupNameEn: a.groupNameEn,
        groupNameNe: a.groupNameNe,
        nameEn: a.nameEn,
        nameNe: a.nameNe,
        price: String(a.price),
        isAvailable: a.isAvailable,
      })),
    });
    setShowItemForm(true);
  }

  async function handleSaveItem(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    const payload = {
      categoryId: itemForm.categoryId,
      nameEn: itemForm.nameEn,
      nameNe: itemForm.nameNe,
      descriptionEn: itemForm.descriptionEn,
      descriptionNe: itemForm.descriptionNe,
      basePrice: Number(itemForm.basePrice),
      imageUrl: itemForm.imageUrl || null,
      prepTimeMinutes: Number(itemForm.prepTimeMinutes || 15),
      spiceEnabled: itemForm.spiceEnabled,
      allowedSpiceLevels: itemForm.allowedSpiceLevels,
      isAvailable: itemForm.isAvailable,
      isActive: itemForm.isActive,
      sortOrder: editingItem ? editingItem.sortOrder : items.length,
      sizes: itemForm.sizes
        .filter((s) => s.nameEn.trim())
        .map((s) => ({
          nameEn: s.nameEn.trim(),
          nameNe: s.nameNe.trim(),
          priceDelta: Number(s.priceDelta || 0),
          isDefault: s.isDefault,
        })),
      addons: itemForm.addons
        .filter((a) => a.nameEn.trim())
        .map((a) => ({
          groupNameEn: a.groupNameEn.trim() || 'Add-ons',
          groupNameNe: a.groupNameNe.trim() || 'थप सामग्री',
          nameEn: a.nameEn.trim(),
          nameNe: a.nameNe.trim(),
          price: Number(a.price || 0),
          isAvailable: a.isAvailable,
        })),
    };

    try {
      if (editingItem) {
        await apiRequest(`/api/admin/menu/items/${editingItem.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setFeedback('Food item updated');
      } else {
        await apiRequest('/api/admin/menu/items', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback('Food item created');
      }
      setShowItemForm(false);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save food item');
    }
  }

  async function handleToggleAvailability(item: MenuItem) {
    setError(null);
    try {
      await apiRequest(`/api/admin/menu/items/${item.id}/availability`, {
        method: 'PATCH',
        body: JSON.stringify({ isAvailable: !item.isAvailable }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update availability');
    }
  }

  async function handleDeleteItem(item: MenuItem) {
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ archived: boolean; deleted: boolean }>(
        `/api/admin/menu/items/${item.id}`,
        { method: 'DELETE' }
      );
      setFeedback(
        res.archived
          ? `"${item.nameEn}" was archived to preserve past orders.`
          : `"${item.nameEn}" deleted.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove item');
    }
  }

  const filteredItems = items.filter((it) => {
    if (filterCategoryId !== 'ALL' && it.categoryId !== filterCategoryId) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        it.nameEn.toLowerCase().includes(q) ||
        it.nameNe.toLowerCase().includes(q) ||
        it.descriptionEn.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.menu}</h2>
          <p className="text-xs text-stone-500">
            Configure custom categories, food photos, sizes, spice levels, paid add-ons, and live availability.
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-xl border border-stone-200 bg-white p-1">
          <button
            type="button"
            onClick={() => setSubTab('items')}
            data-testid="menu-tab-items"
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === 'items' ? 'bg-[#1C1917] text-amber-100' : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            Food Items ({items.filter((i) => i.isActive).length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('categories')}
            data-testid="menu-tab-categories"
            className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              subTab === 'categories'
                ? 'bg-[#1C1917] text-amber-100'
                : 'text-stone-600 hover:bg-stone-100'
            }`}
          >
            Categories ({categories.length})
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

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-8 text-sm text-stone-500">
          Loading menu...
        </div>
      ) : subTab === 'categories' ? (
        <div className="space-y-4">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={openNewCategory}
              data-testid="open-create-category-btn"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
            >
              <Plus className="h-4 w-4" />
              New Category
            </button>
          </div>

          {showCatForm && (
            <form
              onSubmit={handleSaveCategory}
              className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-stone-900">
                  {editingCat ? 'Edit Category' : 'Create Category'}
                </h3>
                <button type="button" onClick={() => setShowCatForm(false)}>
                  <X className="h-4 w-4 text-stone-500" />
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  placeholder="Category Name (English)"
                  value={catForm.nameEn}
                  onChange={(e) => setCatForm({ ...catForm, nameEn: e.target.value })}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                  data-testid="cat-name-en"
                />
                <input
                  type="text"
                  placeholder="Category Name (Nepali)"
                  value={catForm.nameNe}
                  onChange={(e) => setCatForm({ ...catForm, nameNe: e.target.value })}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="Description (English)"
                  value={catForm.descriptionEn}
                  onChange={(e) => setCatForm({ ...catForm, descriptionEn: e.target.value })}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="Description (Nepali)"
                  value={catForm.descriptionNe}
                  onChange={(e) => setCatForm({ ...catForm, descriptionNe: e.target.value })}
                  className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700">
                    <ImagePlus className="h-3.5 w-3.5" />
                    Category Photo
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          setUploadingImage(true);
                          const url = await uploadPhoto(file, 'categories');
                          setCatForm((p) => ({ ...p, imageUrl: url }));
                        } catch (err) {
                          setError(err instanceof ApiError ? err.message : 'Upload failed');
                        } finally {
                          setUploadingImage(false);
                        }
                      }}
                    />
                  </label>
                  {catForm.imageUrl && (
                    <img
                      src={catForm.imageUrl}
                      alt="Category"
                      className="h-9 w-9 rounded-lg object-cover border border-stone-200"
                    />
                  )}
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                    <input
                      type="checkbox"
                      checked={catForm.isActive}
                      onChange={(e) => setCatForm({ ...catForm, isActive: e.target.checked })}
                      className="h-4 w-4 accent-amber-700"
                    />
                    Active
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={uploadingImage}
                  data-testid="cat-save-btn"
                  className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
                >
                  {t.saveChanges}
                </button>
              </div>
            </form>
          )}

          {categories.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
              No food categories yet. Create your first custom category (e.g. Appetizers, Momo, Thakali Set, Beverages).
            </div>
          ) : (
            <div className="space-y-2.5">
              {categories.map((cat, idx) => (
                <div
                  key={cat.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs"
                >
                  <div className="flex items-center gap-3">
                    {cat.imageUrl ? (
                      <img
                        src={cat.imageUrl}
                        alt={cat.nameEn}
                        className="h-11 w-11 rounded-xl object-cover border border-stone-200"
                      />
                    ) : (
                      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
                        <Utensils className="h-5 w-5" />
                      </div>
                    )}
                    <div>
                      <p className="font-semibold text-stone-900">
                        {cat.nameEn}
                        {cat.nameNe ? ` · ${cat.nameNe}` : ''}
                      </p>
                      <p className="text-xs text-stone-500">
                        {cat.descriptionEn || 'No description'} · {cat.itemCount ?? 0} active items
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`mr-2 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        cat.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-stone-100 text-stone-600'
                      }`}
                    >
                      {cat.isActive ? t.active : t.inactive}
                    </span>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveCategory(idx, -1)}
                      className="rounded-lg border border-stone-200 p-1.5 text-stone-600 disabled:opacity-30"
                      aria-label="Move up"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === categories.length - 1}
                      onClick={() => handleMoveCategory(idx, 1)}
                      className="rounded-lg border border-stone-200 p-1.5 text-stone-600 disabled:opacity-30"
                      aria-label="Move down"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditCategory(cat)}
                      className="rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCategory(cat)}
                      className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                      aria-label="Delete category"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-1 flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search menu items..."
                  className="w-full rounded-xl border border-stone-300 bg-white py-2 pl-9 pr-3 text-xs"
                />
              </div>
              <select
                value={filterCategoryId}
                onChange={(e) => setFilterCategoryId(e.target.value)}
                className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs"
              >
                <option value="ALL">All Categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.nameEn}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={categories.length === 0}
              onClick={openNewItem}
              data-testid="open-create-item-btn"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              Add Food Item
            </button>
          </div>

          {showItemForm && (
            <form
              onSubmit={handleSaveItem}
              className="rounded-2xl border border-amber-200 bg-white p-5 shadow-md space-y-5"
            >
              <div className="flex items-center justify-between border-b border-stone-100 pb-3">
                <h3 className="font-display text-xl font-bold text-stone-900">
                  {editingItem ? `Edit: ${editingItem.nameEn}` : 'Add Food Item'}
                </h3>
                <button type="button" onClick={() => setShowItemForm(false)}>
                  <X className="h-4 w-4 text-stone-500" />
                </button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-700">Category</label>
                  <select
                    required
                    value={itemForm.categoryId}
                    onChange={(e) => setItemForm({ ...itemForm, categoryId: e.target.value })}
                    className="w-full rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
                    data-testid="item-category-select"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nameEn}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-700">Food Name (EN)</label>
                  <input
                    type="text"
                    required
                    value={itemForm.nameEn}
                    onChange={(e) => setItemForm({ ...itemForm, nameEn: e.target.value })}
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                    data-testid="item-name-en"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-700">Food Name (NE)</label>
                  <input
                    type="text"
                    value={itemForm.nameNe}
                    onChange={(e) => setItemForm({ ...itemForm, nameNe: e.target.value })}
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-700">Base Price (Rs.)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={itemForm.basePrice}
                    onChange={(e) => setItemForm({ ...itemForm, basePrice: e.target.value })}
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                    data-testid="item-base-price"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-stone-700">Prep Time (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={300}
                    value={itemForm.prepTimeMinutes}
                    onChange={(e) => setItemForm({ ...itemForm, prepTimeMinutes: e.target.value })}
                    className="w-full rounded-xl border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="flex items-end gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-stone-300 bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-700">
                    <ImagePlus className="h-4 w-4" />
                    {uploadingImage ? 'Uploading...' : 'Food Photo'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          setUploadingImage(true);
                          const url = await uploadPhoto(file, 'menu');
                          setItemForm((p) => ({ ...p, imageUrl: url }));
                        } catch (err) {
                          setError(err instanceof ApiError ? err.message : 'Upload failed');
                        } finally {
                          setUploadingImage(false);
                        }
                      }}
                    />
                  </label>
                  {itemForm.imageUrl && (
                    <img
                      src={itemForm.imageUrl}
                      alt="Preview"
                      className="h-10 w-10 rounded-xl object-cover border border-stone-200"
                    />
                  )}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <textarea
                  rows={2}
                  placeholder="Description (English)"
                  value={itemForm.descriptionEn}
                  onChange={(e) => setItemForm({ ...itemForm, descriptionEn: e.target.value })}
                  className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
                <textarea
                  rows={2}
                  placeholder="Description (Nepali)"
                  value={itemForm.descriptionNe}
                  onChange={(e) => setItemForm({ ...itemForm, descriptionNe: e.target.value })}
                  className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
                />
              </div>

              {/* Spice level configuration */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-2">
                <label className="flex items-center gap-2 text-xs font-bold text-stone-800">
                  <input
                    type="checkbox"
                    checked={itemForm.spiceEnabled}
                    onChange={(e) => setItemForm({ ...itemForm, spiceEnabled: e.target.checked })}
                    className="h-4 w-4 accent-amber-700"
                  />
                  Allow Customer Spice Level Selection
                </label>
                {itemForm.spiceEnabled && (
                  <div className="flex flex-wrap gap-3 pt-1">
                    {ALL_SPICE_LEVELS.map((lvl) => {
                      const checked = itemForm.allowedSpiceLevels.includes(lvl);
                      return (
                        <label key={lvl} className="flex items-center gap-1.5 text-xs text-stone-700">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setItemForm((p) => ({
                                ...p,
                                allowedSpiceLevels: checked
                                  ? p.allowedSpiceLevels.filter((x) => x !== lvl)
                                  : [...p.allowedSpiceLevels, lvl],
                              }))
                            }
                            className="accent-amber-700"
                          />
                          {t.customer.spice[lvl]}
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Sizes configuration */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                    Sizes (Optional)
                  </h4>
                  <button
                    type="button"
                    onClick={() =>
                      setItemForm((p) => ({
                        ...p,
                        sizes: [
                          ...p.sizes,
                          { nameEn: '', nameNe: '', priceDelta: '0', isDefault: p.sizes.length === 0 },
                        ],
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700"
                  >
                    <Plus className="h-3 w-3" /> Add Size
                  </button>
                </div>
                {itemForm.sizes.map((sz, i) => (
                  <div key={i} className="grid gap-2 sm:grid-cols-4 items-center">
                    <input
                      type="text"
                      placeholder="Size Name (e.g. Large)"
                      value={sz.nameEn}
                      onChange={(e) =>
                        setItemForm((p) => ({
                          ...p,
                          sizes: p.sizes.map((x, idx) => (idx === i ? { ...x, nameEn: e.target.value } : x)),
                        }))
                      }
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="number"
                      step="0.01"
                      placeholder="Extra Price (+/-)"
                      value={sz.priceDelta}
                      onChange={(e) =>
                        setItemForm((p) => ({
                          ...p,
                          sizes: p.sizes.map((x, idx) => (idx === i ? { ...x, priceDelta: e.target.value } : x)),
                        }))
                      }
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <label className="flex items-center gap-1.5 text-xs text-stone-700">
                      <input
                        type="radio"
                        name="defaultSize"
                        checked={sz.isDefault}
                        onChange={() =>
                          setItemForm((p) => ({
                            ...p,
                            sizes: p.sizes.map((x, idx) => ({ ...x, isDefault: idx === i })),
                          }))
                        }
                      />
                      Default
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setItemForm((p) => ({ ...p, sizes: p.sizes.filter((_, idx) => idx !== i) }))
                      }
                      className="justify-self-start text-xs text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>

              {/* Paid Add-ons / Extra Ingredients */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                    Add-ons &amp; Extra Ingredients
                  </h4>
                  <button
                    type="button"
                    onClick={() =>
                      setItemForm((p) => ({
                        ...p,
                        addons: [
                          ...p.addons,
                          {
                            groupNameEn: 'Extra Ingredients',
                            groupNameNe: 'थप सामग्री',
                            nameEn: '',
                            nameNe: '',
                            price: '0',
                            isAvailable: true,
                          },
                        ],
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-700"
                  >
                    <Plus className="h-3 w-3" /> Add Option
                  </button>
                </div>
                {itemForm.addons.map((ad, i) => (
                  <div key={i} className="grid gap-2 sm:grid-cols-4 items-center">
                    <input
                      type="text"
                      placeholder="Group (e.g. Extras)"
                      value={ad.groupNameEn}
                      onChange={(e) =>
                        setItemForm((p) => ({
                          ...p,
                          addons: p.addons.map((x, idx) =>
                            idx === i ? { ...x, groupNameEn: e.target.value } : x
                          ),
                        }))
                      }
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      placeholder="Add-on Name (e.g. Extra Cheese)"
                      value={ad.nameEn}
                      onChange={(e) =>
                        setItemForm((p) => ({
                          ...p,
                          addons: p.addons.map((x, idx) =>
                            idx === i ? { ...x, nameEn: e.target.value } : x
                          ),
                        }))
                      }
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      placeholder="Price (Rs.)"
                      value={ad.price}
                      onChange={(e) =>
                        setItemForm((p) => ({
                          ...p,
                          addons: p.addons.map((x, idx) =>
                            idx === i ? { ...x, price: e.target.value } : x
                          ),
                        }))
                      }
                      className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setItemForm((p) => ({ ...p, addons: p.addons.filter((_, idx) => idx !== i) }))
                      }
                      className="justify-self-start text-xs text-rose-600 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-stone-700">
                  <input
                    type="checkbox"
                    checked={itemForm.isAvailable}
                    onChange={(e) => setItemForm({ ...itemForm, isAvailable: e.target.checked })}
                    className="h-4 w-4 accent-amber-700"
                  />
                  Currently Available for Ordering
                </label>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setShowItemForm(false)}
                    className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-600"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={uploadingImage}
                    data-testid="item-save-btn"
                    className="rounded-xl bg-[#1C1917] px-5 py-2 text-xs font-semibold text-amber-100"
                  >
                    {t.saveChanges}
                  </button>
                </div>
              </div>
            </form>
          )}

          {filteredItems.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
              {categories.length === 0
                ? 'Create a food category first under the Categories tab.'
                : 'No food items match your current filter.'}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredItems.map((item) => (
                <div
                  key={item.id}
                  className={`flex flex-col justify-between rounded-2xl border bg-white p-4 shadow-xs ${
                    !item.isActive ? 'border-stone-200 opacity-60' : 'border-stone-200'
                  }`}
                >
                  <div>
                    <div className="flex gap-3">
                      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-stone-200 bg-stone-100">
                        {item.imageUrl ? (
                          <img
                            src={item.imageUrl}
                            alt={item.nameEn}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-stone-400">
                            <Utensils className="h-5 w-5" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-800">
                          {item.categoryNameEn}
                        </p>
                        <h3 className="truncate font-bold text-stone-900">{item.nameEn}</h3>
                        <p className="text-sm font-bold text-stone-800">
                          Rs. {item.basePrice.toFixed(2)}
                        </p>
                      </div>
                    </div>
                    {item.descriptionEn && (
                      <p className="mt-2 line-clamp-2 text-xs text-stone-500">{item.descriptionEn}</p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] text-stone-500">
                      {item.sizes.length > 0 && (
                        <span className="rounded bg-stone-100 px-2 py-0.5">
                          {item.sizes.length} sizes
                        </span>
                      )}
                      {item.addons.length > 0 && (
                        <span className="rounded bg-stone-100 px-2 py-0.5">
                          {item.addons.length} add-ons
                        </span>
                      )}
                      {!item.isActive && (
                        <span className="rounded bg-rose-100 px-2 py-0.5 text-rose-700 font-semibold">
                          Archived
                        </span>
                      )}
                    </div>
                  </div>

                  {item.isActive && (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-3">
                      <button
                        type="button"
                        onClick={() => handleToggleAvailability(item)}
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold ${
                          item.isAvailable
                            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                        }`}
                      >
                        {item.isAvailable ? (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5" /> Available
                          </>
                        ) : (
                          <>
                            <XCircle className="h-3.5 w-3.5" /> Unavailable
                          </>
                        )}
                      </button>

                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditItem(item)}
                          className="rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                        >
                          {t.edit}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteItem(item)}
                          className="rounded-lg border border-rose-200 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
                          aria-label="Delete or archive item"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
