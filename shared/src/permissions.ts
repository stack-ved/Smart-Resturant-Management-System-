import type { Permission, PublicStaffProfile, StaffRole } from './types.js';

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  OWNER: [
    'restaurant.settings.read',
    'restaurant.settings.write',
    'restaurant.ownership.manage',
    'staff.read',
    'staff.manage',
    'tables.read',
    'tables.manage',
    'tables.assign_occupancy',
    'menu.read',
    'menu.manage',
    'orders.read_all',
    'orders.create_for_customer',
    'orders.kitchen_workflow',
    'orders.serve',
    'orders.request_review',
    'billing.checkout_request',
    'billing.discounts.apply',
    'payments.config.manage',
    'payments.verify_online',
    'payments.confirm_cash',
    'reports.financial.read',
    'reservations.read',
    'reservations.approve_reject',
    'inventory.read',
    'inventory.manage',
    'reviews.read',
    'audit.read',
  ],
  ADMIN: [
    'restaurant.settings.read',
    'restaurant.settings.write',
    'staff.read',
    'staff.manage',
    'tables.read',
    'tables.manage',
    'tables.assign_occupancy',
    'menu.read',
    'menu.manage',
    'orders.read_all',
    'orders.create_for_customer',
    'orders.kitchen_workflow',
    'orders.serve',
    'orders.request_review',
    'billing.checkout_request',
    'billing.discounts.apply',
    'payments.config.manage',
    'payments.verify_online',
    'payments.confirm_cash',
    'reports.financial.read',
    'reservations.read',
    'reservations.approve_reject',
    'inventory.read',
    'inventory.manage',
    'reviews.read',
    'audit.read',
  ],
  CHEF: [
    'restaurant.settings.read',
    'tables.read',
    'menu.read',
    'orders.read_all',
    'orders.kitchen_workflow',
    'orders.request_review',
    'inventory.read',
  ],
  WAITER: [
    'restaurant.settings.read',
    'tables.read',
    'tables.assign_occupancy',
    'menu.read',
    'orders.read_all',
    'orders.create_for_customer',
    'orders.serve',
    'orders.request_review',
    'billing.checkout_request',
    'reservations.read',
  ],
};

export function getPermissionsForRole(role: StaffRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function hasPermission(role: StaffRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/**
 * Checks whether an acting staff member can modify/disable/change PIN of a target staff member.
 * Protects the primary owner account and owner-level modifications from Admin.
 */
export function canMutateStaffMember(
  actor: Pick<PublicStaffProfile, 'id' | 'role' | 'isPrimaryOwner'>,
  target: Pick<PublicStaffProfile, 'id' | 'role' | 'isPrimaryOwner'>,
  nextRole?: StaffRole
): { allowed: boolean; reason?: string } {
  if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
    return { allowed: false, reason: 'Insufficient role to manage staff' };
  }

  if (target.isPrimaryOwner && actor.id !== target.id) {
    return { allowed: false, reason: 'Primary owner account is protected' };
  }

  if (actor.role === 'ADMIN') {
    if (target.role === 'OWNER' || target.isPrimaryOwner) {
      return { allowed: false, reason: 'Admin cannot modify owner accounts' };
    }
    if (nextRole === 'OWNER') {
      return { allowed: false, reason: 'Admin cannot promote or create owner accounts' };
    }
  }

  return { allowed: true };
}

/**
 * Enforces kitchen rule: all chefs can view all orders,
 * only the assigned chef (or Owner/Admin override) can modify an assigned order.
 */
export function canChefModifyOrder(
  actingRole: StaffRole,
  actingChefId: string | null,
  assignedChefId: string | null
): boolean {
  if (actingRole === 'OWNER' || actingRole === 'ADMIN') {
    return true;
  }
  if (actingRole !== 'CHEF') {
    return false;
  }
  if (!actingChefId) {
    return false;
  }
  if (!assignedChefId) {
    // Unassigned NEW order can be claimed/accepted by an identified chef
    return true;
  }
  return assignedChefId === actingChefId;
}
