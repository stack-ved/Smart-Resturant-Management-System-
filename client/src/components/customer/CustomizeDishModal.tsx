import { useState } from 'react';
import { roundMoney, type MenuItem, type SpiceLevel } from '@rms/shared';
import { Clock, Flame, Minus, Plus, X } from 'lucide-react';
import { useI18n } from '../../context/I18nContext';
import type { CustomerCartItem } from './types';

interface Props {
  item: MenuItem;
  onClose: () => void;
  onAdd: (cartItem: CustomerCartItem) => void;
}

export function CustomizeDishModal({ item, onClose, onAdd }: Props) {
  const { language, t } = useI18n();

  const defaultSize = item.sizes.find((s) => s.isDefault) ?? item.sizes[0] ?? null;
  const [selectedSizeId, setSelectedSizeId] = useState<string | null>(defaultSize?.id ?? null);
  const [spiceLevel, setSpiceLevel] = useState<SpiceLevel | null>(
    item.spiceEnabled && item.allowedSpiceLevels.length > 0 ? item.allowedSpiceLevels[0] : null
  );
  const [selectedAddonIds, setSelectedAddonIds] = useState<string[]>([]);
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [quantity, setQuantity] = useState(1);

  const selectedSize = item.sizes.find((s) => s.id === selectedSizeId) ?? null;
  const selectedAddons = item.addons.filter((a) => selectedAddonIds.includes(a.id));
  const unitBase = Math.max(0, item.basePrice + (selectedSize?.priceDelta ?? 0));
  const addonsTotal = selectedAddons.reduce((s, a) => s + a.price, 0);
  const lineTotal = roundMoney((unitBase + addonsTotal) * quantity);

  // Group add-ons by groupNameEn
  const addonGroups = item.addons.reduce<Record<string, typeof item.addons>>((acc, ad) => {
    const key = language === 'ne' && ad.groupNameNe ? ad.groupNameNe : ad.groupNameEn;
    acc[key] = acc[key] ?? [];
    acc[key].push(ad);
    return acc;
  }, {});

  function toggleAddon(id: string) {
    setSelectedAddonIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  function handleConfirm() {
    onAdd({
      cartLineId: crypto.randomUUID(),
      menuItem: item,
      sizeId: selectedSize?.id ?? null,
      sizeName: selectedSize
        ? language === 'ne' && selectedSize.nameNe
          ? selectedSize.nameNe
          : selectedSize.nameEn
        : null,
      sizePriceDelta: selectedSize?.priceDelta ?? 0,
      spiceLevel,
      addonIds: selectedAddonIds,
      addonSnapshots: selectedAddons.map((a) => ({
        id: a.id,
        nameEn: a.nameEn,
        nameNe: a.nameNe,
        price: a.price,
      })),
      specialInstructions: specialInstructions.trim(),
      quantity,
    });
    onClose();
  }

  const displayName = language === 'ne' && item.nameNe ? item.nameNe : item.nameEn;
  const displayDesc =
    language === 'ne' && item.descriptionNe ? item.descriptionNe : item.descriptionEn;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-stone-950/50 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <div className="relative">
          {item.imageUrl ? (
            <img
              src={item.imageUrl}
              alt={displayName}
              className="h-48 w-full object-cover"
            />
          ) : (
            <div className="h-24 bg-gradient-to-r from-amber-50 to-stone-100" />
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/90 text-stone-800 shadow-md"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5 sm:p-6">
          <div>
            <div className="flex items-start justify-between gap-3">
              <h2 className="font-display text-2xl font-bold text-stone-900">{displayName}</h2>
              <span className="shrink-0 text-base font-bold text-amber-800">
                Rs. {item.basePrice.toFixed(2)}
              </span>
            </div>
            {displayDesc && <p className="mt-1 text-xs leading-relaxed text-stone-600">{displayDesc}</p>}
            <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-stone-500">
              <Clock className="h-3 w-3" /> ~{item.prepTimeMinutes} {t.customer.prepTime}
            </p>
          </div>

          {item.sizes.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                {t.customer.size}
              </h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {item.sizes.map((sz) => {
                  const active = sz.id === selectedSizeId;
                  const szName = language === 'ne' && sz.nameNe ? sz.nameNe : sz.nameEn;
                  return (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => setSelectedSizeId(sz.id)}
                      className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                        active
                          ? 'border-amber-600 bg-amber-50 text-amber-950'
                          : 'border-stone-200 bg-white text-stone-700 hover:border-stone-300'
                      }`}
                    >
                      <span className="block">{szName}</span>
                      <span className="text-[11px] text-stone-500">
                        {sz.priceDelta >= 0 ? `+Rs. ${sz.priceDelta}` : `-Rs. ${Math.abs(sz.priceDelta)}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {item.spiceEnabled && item.allowedSpiceLevels.length > 0 && (
            <div className="space-y-2">
              <h3 className="flex items-center gap-1 text-xs font-bold uppercase tracking-wider text-stone-700">
                <Flame className="h-3.5 w-3.5 text-amber-700" />
                {t.customer.spiceLevel}
              </h3>
              <div className="flex flex-wrap gap-2">
                {item.allowedSpiceLevels.map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setSpiceLevel(lvl)}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      spiceLevel === lvl
                        ? 'border-amber-600 bg-amber-50 text-amber-950'
                        : 'border-stone-200 bg-white text-stone-700'
                    }`}
                  >
                    {t.customer.spice[lvl]}
                  </button>
                ))}
              </div>
            </div>
          )}

          {Object.entries(addonGroups).map(([groupTitle, options]) => (
            <div key={groupTitle} className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700">
                {groupTitle}
              </h3>
              <div className="space-y-1.5">
                {options.map((ad) => {
                  const checked = selectedAddonIds.includes(ad.id);
                  const adName = language === 'ne' && ad.nameNe ? ad.nameNe : ad.nameEn;
                  return (
                    <label
                      key={ad.id}
                      className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
                        checked
                          ? 'border-amber-500 bg-amber-50/70'
                          : 'border-stone-200 bg-white'
                      }`}
                    >
                      <span className="flex items-center gap-2 font-medium text-stone-800">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleAddon(ad.id)}
                          className="h-4 w-4 accent-amber-700"
                        />
                        {adName}
                      </span>
                      <span className="font-semibold text-stone-600">
                        +Rs. {ad.price.toFixed(2)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          ))}

          <div>
            <label className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-stone-700">
              {t.customer.specialInstructions}
            </label>
            <textarea
              rows={2}
              maxLength={300}
              value={specialInstructions}
              onChange={(e) => setSpecialInstructions(e.target.value)}
              placeholder={t.customer.instructionsPlaceholder}
              className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs focus:border-amber-600 focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-stone-100 pt-4">
            <div className="flex items-center gap-2 rounded-xl border border-stone-300 px-2 py-1">
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                className="p-1 text-stone-700"
                aria-label="Decrease quantity"
              >
                <Minus className="h-4 w-4" />
              </button>
              <span className="w-6 text-center text-sm font-bold text-stone-900">{quantity}</span>
              <button
                type="button"
                onClick={() => setQuantity((q) => Math.min(50, q + 1))}
                className="p-1 text-stone-700"
                aria-label="Increase quantity"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleConfirm}
              data-testid="confirm-add-to-cart"
              className="flex-1 rounded-xl bg-[#1C1917] px-4 py-3 text-xs font-semibold text-amber-100 shadow-md transition hover:bg-stone-800"
            >
              {t.customer.addToCart} · Rs. {lineTotal.toFixed(2)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
