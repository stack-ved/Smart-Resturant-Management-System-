import { roundMoney, type MenuItem, type SpiceLevel } from '@rms/shared';

export interface CustomerCartItem {
  cartLineId: string;
  menuItem: MenuItem;
  sizeId: string | null;
  sizeName: string | null;
  sizePriceDelta: number;
  spiceLevel: SpiceLevel | null;
  addonIds: string[];
  addonSnapshots: Array<{ id: string; nameEn: string; nameNe: string; price: number }>;
  specialInstructions: string;
  quantity: number;
}

export function getCartLineUnitPrice(item: CustomerCartItem): number {
  const addonsSum = item.addonSnapshots.reduce((sum, a) => sum + a.price, 0);
  return roundMoney(Math.max(0, item.menuItem.basePrice + item.sizePriceDelta) + addonsSum);
}

export function getCartLineTotal(item: CustomerCartItem): number {
  return roundMoney(getCartLineUnitPrice(item) * item.quantity);
}
