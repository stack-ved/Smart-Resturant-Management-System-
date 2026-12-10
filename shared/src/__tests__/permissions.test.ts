import { describe, expect, it } from 'vitest';
import {
  calculateBillTotals,
  canChefModifyOrder,
  canMutateStaffMember,
  hasPermission,
} from '../index.js';

describe('RBAC permissions', () => {
  it('denies waiter financial, payment config, cash confirmation, and online verification', () => {
    expect(hasPermission('WAITER', 'reports.financial.read')).toBe(false);
    expect(hasPermission('WAITER', 'payments.config.manage')).toBe(false);
    expect(hasPermission('WAITER', 'payments.confirm_cash')).toBe(false);
    expect(hasPermission('WAITER', 'payments.verify_online')).toBe(false);
    expect(hasPermission('WAITER', 'restaurant.settings.write')).toBe(false);
    expect(hasPermission('WAITER', 'orders.serve')).toBe(true);
    expect(hasPermission('WAITER', 'billing.checkout_request')).toBe(true);
  });

  it('protects primary owner and owner role from admin modification', () => {
    const admin = { id: 'admin-1', role: 'ADMIN' as const, isPrimaryOwner: false };
    const primaryOwner = { id: 'owner-1', role: 'OWNER' as const, isPrimaryOwner: true };
    const secondaryOwner = { id: 'owner-2', role: 'OWNER' as const, isPrimaryOwner: false };
    const waiter = { id: 'waiter-1', role: 'WAITER' as const, isPrimaryOwner: false };

    expect(canMutateStaffMember(admin, primaryOwner).allowed).toBe(false);
    expect(canMutateStaffMember(admin, secondaryOwner).allowed).toBe(false);
    expect(canMutateStaffMember(admin, waiter, 'OWNER').allowed).toBe(false);
    expect(canMutateStaffMember(admin, waiter, 'CHEF').allowed).toBe(true);
    expect(canMutateStaffMember(secondaryOwner, primaryOwner).allowed).toBe(false);
    expect(canMutateStaffMember(primaryOwner, primaryOwner).allowed).toBe(true);
  });

  it('allows only assigned chef (or owner/admin) to modify assigned kitchen orders', () => {
    expect(canChefModifyOrder('CHEF', 'chef-1', null)).toBe(true);
    expect(canChefModifyOrder('CHEF', 'chef-1', 'chef-1')).toBe(true);
    expect(canChefModifyOrder('CHEF', 'chef-1', 'chef-2')).toBe(false);
    expect(canChefModifyOrder('CHEF', null, 'chef-1')).toBe(false);
    expect(canChefModifyOrder('OWNER', null, 'chef-2')).toBe(true);
    expect(canChefModifyOrder('ADMIN', null, 'chef-2')).toBe(true);
  });
});

describe('Billing calculation', () => {
  it('computes percentage discount, optional service charge, and VAT accurately', () => {
    const res = calculateBillTotals({
      subtotal: 1000,
      discountType: 'PERCENTAGE',
      discountValue: 10,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      vatPercent: 13,
    });
    expect(res.subtotal).toBe(1000);
    expect(res.discountAmount).toBe(100);
    expect(res.taxableAmount).toBe(900);
    expect(res.serviceChargeAmount).toBe(90);
    expect(res.vatAmount).toBe(128.7);
    expect(res.totalAmount).toBe(1118.7);
  });

  it('caps fixed discount at subtotal and omits service charge when disabled', () => {
    const res = calculateBillTotals({
      subtotal: 250,
      discountType: 'FIXED',
      discountValue: 500,
      serviceChargeEnabled: false,
      serviceChargePercent: 10,
      vatPercent: 13,
    });
    expect(res.discountAmount).toBe(250);
    expect(res.totalAmount).toBe(0);
  });

  it('prevents IEEE-754 floating-point drift on decimal additions and rounding boundaries', () => {
    const floatTrap = calculateBillTotals({
      subtotal: 0.1 + 0.2,
      vatPercent: 13,
      serviceChargeEnabled: false,
      serviceChargePercent: 0,
    });
    expect(floatTrap.subtotal).toBe(0.3);
    expect(floatTrap.vatAmount).toBe(0.04);
    expect(floatTrap.totalAmount).toBe(0.34);

    // 10.05 * 10% = 1.005 -> rounds deterministically to 1.01 (101 paisa)
    const boundary = calculateBillTotals({
      subtotal: 10.05,
      discountType: 'PERCENTAGE',
      discountValue: 10,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      vatPercent: 13,
    });
    expect(boundary.discountAmount).toBe(1.01);
    expect(boundary.taxableAmount).toBe(9.04);
    expect(boundary.serviceChargeAmount).toBe(0.9);
    expect(boundary.vatAmount).toBe(1.29);
    expect(boundary.totalAmount).toBe(11.23);
  });

  it('handles zero-value amounts, large quantities, and invalid rate/discount limits safely', () => {
    const zero = calculateBillTotals({
      subtotal: 0,
      discountType: 'PERCENTAGE',
      discountValue: 20,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      vatPercent: 13,
    });
    expect(zero.subtotal).toBe(0);
    expect(zero.totalAmount).toBe(0);

    const large = calculateBillTotals({
      subtotal: 1250000.75,
      discountType: 'FIXED',
      discountValue: 50000.25,
      serviceChargeEnabled: true,
      serviceChargePercent: 10,
      vatPercent: 13,
    });
    // taxable = 1200000.50; sc = 120000.05; vatBase = 1320000.55; vat = 171600.07; total = 1491600.62
    expect(large.taxableAmount).toBe(1200000.5);
    expect(large.serviceChargeAmount).toBe(120000.05);
    expect(large.vatAmount).toBe(171600.07);
    expect(large.totalAmount).toBe(1491600.62);

    const clamped = calculateBillTotals({
      subtotal: 100,
      discountType: 'PERCENTAGE',
      discountValue: 150,
      serviceChargeEnabled: true,
      serviceChargePercent: -5,
      vatPercent: -10,
    });
    expect(clamped.discountAmount).toBe(100);
    expect(clamped.serviceChargeAmount).toBe(0);
    expect(clamped.vatAmount).toBe(0);
    expect(clamped.totalAmount).toBe(0);
  });
});
