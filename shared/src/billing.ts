import type { DiscountType } from './types.js';

/**
 * Converts a decimal currency value to integer minor units (paisa/cents)
 * to eliminate IEEE-754 floating-point drift during arithmetic.
 */
export function toMinorUnits(amount: number): number {
  return Math.round((amount + Number.EPSILON) * 100);
}

export function fromMinorUnits(minor: number): number {
  return Math.round(minor) / 100;
}

export function roundMoney(amount: number): number {
  return fromMinorUnits(toMinorUnits(amount));
}

export interface BillCalculationInput {
  subtotal: number;
  discountType?: DiscountType | null;
  discountValue?: number;
  vatPercent: number;
  serviceChargeEnabled: boolean;
  serviceChargePercent: number;
}

export interface BillCalculationResult {
  subtotal: number;
  discountAmount: number;
  taxableAmount: number;
  serviceChargeAmount: number;
  vatAmount: number;
  totalAmount: number;
}

/**
 * Pure deterministic billing computation shared between server and offline client.
 * Tax & Charge Calculation Order (in integer minor units):
 *   1. subtotal (trusted sum of order items)
 *   2. discountAmount (PERCENTAGE of subtotal or FIXED capped at subtotal)
 *   3. taxableAmount = max(0, subtotal - discountAmount)
 *   4. serviceChargeAmount = taxableAmount * serviceChargePercent / 100 (if enabled)
 *   5. vatBase = taxableAmount + serviceChargeAmount
 *   6. vatAmount = vatBase * vatPercent / 100
 *   7. totalAmount = taxableAmount + serviceChargeAmount + vatAmount
 */
export function calculateBillTotals(input: BillCalculationInput): BillCalculationResult {
  const subtotalMinor = Math.max(0, toMinorUnits(input.subtotal));
  let discountMinor = 0;

  if (input.discountType && input.discountValue && input.discountValue > 0) {
    if (input.discountType === 'PERCENTAGE') {
      const pct = Math.min(100, Math.max(0, input.discountValue));
      discountMinor = Math.round((subtotalMinor * pct) / 100);
    } else {
      discountMinor = Math.min(subtotalMinor, Math.max(0, toMinorUnits(input.discountValue)));
    }
  }

  const taxableMinor = Math.max(0, subtotalMinor - discountMinor);
  const serviceChargePercent = Math.max(0, input.serviceChargePercent);
  const vatPercent = Math.max(0, input.vatPercent);
  const serviceChargeMinor =
    input.serviceChargeEnabled && serviceChargePercent > 0
      ? Math.round((taxableMinor * serviceChargePercent) / 100)
      : 0;
  const vatBaseMinor = taxableMinor + serviceChargeMinor;
  const vatMinor = vatPercent > 0 ? Math.round((vatBaseMinor * vatPercent) / 100) : 0;
  const totalMinor = taxableMinor + serviceChargeMinor + vatMinor;

  return {
    subtotal: fromMinorUnits(subtotalMinor),
    discountAmount: fromMinorUnits(discountMinor),
    taxableAmount: fromMinorUnits(taxableMinor),
    serviceChargeAmount: fromMinorUnits(serviceChargeMinor),
    vatAmount: fromMinorUnits(vatMinor),
    totalAmount: fromMinorUnits(totalMinor),
  };
}
