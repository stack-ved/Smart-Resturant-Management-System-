import React, { useEffect, useState } from 'react';
import type { Language, RestaurantSettings } from '@rms/shared';
import { ImagePlus, Save, Trash2, UtensilsCrossed } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';
import { useAuth } from '../../context/AuthContext';

export function AdminSettingsSection() {
  const { t, setLanguage } = useI18n();
  const { refreshSession } = useAuth();

  const [form, setForm] = useState({
    restaurantName: '',
    phone: '',
    whatsapp: '',
    email: '',
    address: '',
    vatPercent: '13',
    serviceChargeEnabled: false,
    serviceChargePercent: '10',
    defaultLanguage: 'en' as Language,
    receiptHeader: '',
    receiptFooter: '',
  });
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  function hydrateForm(s: RestaurantSettings) {
    setForm({
      restaurantName: s.restaurantName,
      phone: s.phone,
      whatsapp: s.whatsapp,
      email: s.email,
      address: s.address,
      vatPercent: String(s.vatPercent),
      serviceChargeEnabled: s.serviceChargeEnabled,
      serviceChargePercent: String(s.serviceChargePercent),
      defaultLanguage: s.defaultLanguage,
      receiptHeader: s.receiptHeader,
      receiptFooter: s.receiptFooter,
    });
    setLogoUrl(s.logoUrl);
  }

  useEffect(() => {
    setLoading(true);
    apiRequest<RestaurantSettings>('/api/admin/settings')
      .then((s) => hydrateForm(s))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load settings'))
      .finally(() => setLoading(false));
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    setSaving(true);
    try {
      const updated = await apiRequest<RestaurantSettings>('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          vatPercent: Number(form.vatPercent),
          serviceChargePercent: Number(form.serviceChargePercent),
        }),
      });
      hydrateForm(updated);
      setLanguage(updated.defaultLanguage);
      await refreshSession();
      setSuccess(t.savedSuccess);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update settings');
    } finally {
      setSaving(false);
    }
  }

  async function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setSuccess(null);
    setUploadingLogo(true);
    try {
      const body = new FormData();
      body.append('logo', file);
      const updated = await apiRequest<RestaurantSettings>('/api/admin/settings/logo', {
        method: 'POST',
        body,
      });
      setLogoUrl(updated.logoUrl);
      await refreshSession();
      setSuccess('Logo updated successfully');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to upload logo');
    } finally {
      setUploadingLogo(false);
      e.target.value = '';
    }
  }

  async function handleRemoveLogo() {
    setError(null);
    setSuccess(null);
    setUploadingLogo(true);
    try {
      const updated = await apiRequest<RestaurantSettings>('/api/admin/settings/logo', {
        method: 'DELETE',
      });
      setLogoUrl(updated.logoUrl);
      await refreshSession();
      setSuccess('Logo removed');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to remove logo');
    } finally {
      setUploadingLogo(false);
    }
  }

  if (loading) {
    return <div className="rounded-2xl border border-stone-200 bg-white p-8 text-sm text-stone-500">Loading settings...</div>;
  }

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs">
        <h2 className="font-display text-2xl font-bold text-stone-900">{t.logo}</h2>
        <p className="mt-1 text-xs text-stone-500">
          Upload PNG, JPEG, or WebP (max 2MB). Magic-byte validated on server.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-4">
          <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-2xl border border-stone-200 bg-stone-50 text-amber-700">
            {logoUrl ? (
              <img src={logoUrl} alt="Restaurant Logo" className="h-full w-full object-cover" />
            ) : (
              <UtensilsCrossed className="h-7 w-7" />
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100 transition hover:bg-stone-800">
              <ImagePlus className="h-4 w-4" />
              <span>{uploadingLogo ? 'Uploading...' : t.uploadLogo}</span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={handleLogoChange}
                disabled={uploadingLogo}
                className="hidden"
                data-testid="logo-file-input"
              />
            </label>
            {logoUrl && (
              <button
                type="button"
                onClick={handleRemoveLogo}
                disabled={uploadingLogo}
                className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t.removeLogo}
              </button>
            )}
          </div>
        </div>
      </div>

      <form onSubmit={handleSave} className="rounded-2xl border border-stone-200 bg-white p-6 shadow-xs space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.restaurantName}</label>
            <input
              type="text"
              required
              value={form.restaurantName}
              onChange={(e) => setForm({ ...form, restaurantName: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
              data-testid="settings-name"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.defaultLanguage}</label>
            <select
              value={form.defaultLanguage}
              onChange={(e) => setForm({ ...form, defaultLanguage: e.target.value as Language })}
              className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
              data-testid="settings-language"
            >
              <option value="en">{t.english}</option>
              <option value="ne">{t.nepali}</option>
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.phone}</label>
            <input
              type="text"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
              data-testid="settings-phone"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.whatsapp}</label>
            <input
              type="text"
              value={form.whatsapp}
              onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.email}</label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.address}</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.vatPercent}</label>
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              value={form.vatPercent}
              onChange={(e) => setForm({ ...form, vatPercent: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
              data-testid="settings-vat"
            />
          </div>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-stone-700">
              <input
                type="checkbox"
                checked={form.serviceChargeEnabled}
                onChange={(e) => setForm({ ...form, serviceChargeEnabled: e.target.checked })}
                className="h-4 w-4 rounded border-stone-300 accent-amber-700"
              />
              {t.enableServiceCharge}
            </label>
            <input
              type="number"
              min={0}
              max={100}
              step="0.01"
              disabled={!form.serviceChargeEnabled}
              value={form.serviceChargePercent}
              onChange={(e) => setForm({ ...form, serviceChargePercent: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm disabled:bg-stone-100 focus:border-amber-600 focus:outline-none"
              placeholder={t.serviceChargePercent}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.receiptHeader}</label>
            <textarea
              rows={2}
              value={form.receiptHeader}
              onChange={(e) => setForm({ ...form, receiptHeader: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-stone-700">{t.receiptFooter}</label>
            <textarea
              rows={2}
              value={form.receiptFooter}
              onChange={(e) => setForm({ ...form, receiptFooter: e.target.value })}
              className="w-full rounded-xl border border-stone-300 px-3.5 py-2 text-sm focus:border-amber-600 focus:outline-none"
            />
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700">
            {error}
          </div>
        )}
        {success && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-700">
            {success}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-[#1C1917] px-5 py-2.5 text-xs font-semibold text-amber-100 transition hover:bg-stone-800 disabled:opacity-50"
            data-testid="settings-save-btn"
          >
            <Save className="h-4 w-4" />
            {saving ? t.saving : t.saveChanges}
          </button>
        </div>
      </form>
    </div>
  );
}
