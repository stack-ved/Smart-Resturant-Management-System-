import { z } from 'zod';

export const StaffRoleSchema = z.enum(['OWNER', 'ADMIN', 'CHEF', 'WAITER']);
export type StaffRole = z.infer<typeof StaffRoleSchema>;

export const LanguageSchema = z.enum(['en', 'ne']);
export type Language = z.infer<typeof LanguageSchema>;

export const TableStatusSchema = z.enum(['AVAILABLE', 'OCCUPIED', 'RESERVED', 'MERGED']);
export type TableStatus = z.infer<typeof TableStatusSchema>;

export const OrderStatusSchema = z.enum([
  'NEW',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'SERVED',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const SpiceLevelSchema = z.enum(['MILD', 'MEDIUM', 'HOT', 'EXTRA_HOT']);
export type SpiceLevel = z.infer<typeof SpiceLevelSchema>;

export const PaymentMethodSchema = z.enum(['ESEWA', 'KHALTI', 'CASH', 'BANK_TRANSFER']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

export const PaymentStatusSchema = z.enum([
  'PENDING',
  'SUBMITTED_FOR_VERIFICATION',
  'VERIFIED',
  'REJECTED',
  'FAILED',
]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const BillTypeSchema = z.enum(['INDIVIDUAL', 'COMBINED_TABLE']);
export type BillType = z.infer<typeof BillTypeSchema>;

export const BillStatusSchema = z.enum(['UNPAID', 'PARTIALLY_PAID', 'PAID', 'VOID']);
export type BillStatus = z.infer<typeof BillStatusSchema>;

export const DiscountTypeSchema = z.enum(['PERCENTAGE', 'FIXED']);
export type DiscountType = z.infer<typeof DiscountTypeSchema>;

export const ReservationTypeSchema = z.enum(['ONLINE', 'WALK_IN']);
export type ReservationType = z.infer<typeof ReservationTypeSchema>;

export const ReservationStatusSchema = z.enum([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'COMPLETED',
]);
export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;

export const OrderRequestTypeSchema = z.enum(['CANCEL', 'MODIFY']);
export type OrderRequestType = z.infer<typeof OrderRequestTypeSchema>;

export const OrderRequestStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']);
export type OrderRequestStatus = z.infer<typeof OrderRequestStatusSchema>;

export interface PublicStaffProfile {
  id: string;
  username: string;
  fullName: string;
  role: StaffRole;
  isPrimaryOwner: boolean;
  isActive: boolean;
  preferredLanguage: Language;
  createdAt: string;
  updatedAt: string;
}

export interface SessionInfo {
  sessionId: string;
  staff: PublicStaffProfile;
  activeChef: PublicStaffProfile | null;
  permissions: Permission[];
  expiresAt: string;
}

export type Permission =
  | 'restaurant.settings.read'
  | 'restaurant.settings.write'
  | 'restaurant.ownership.manage'
  | 'staff.read'
  | 'staff.manage'
  | 'tables.read'
  | 'tables.manage'
  | 'tables.assign_occupancy'
  | 'menu.read'
  | 'menu.manage'
  | 'orders.read_all'
  | 'orders.create_for_customer'
  | 'orders.kitchen_workflow'
  | 'orders.serve'
  | 'orders.request_review'
  | 'billing.checkout_request'
  | 'billing.discounts.apply'
  | 'payments.config.manage'
  | 'payments.verify_online'
  | 'payments.confirm_cash'
  | 'reports.financial.read'
  | 'reservations.read'
  | 'reservations.approve_reject'
  | 'inventory.read'
  | 'inventory.manage'
  | 'reviews.read'
  | 'audit.read';

export interface RestaurantSettings {
  id: string;
  restaurantName: string;
  logoUrl: string | null;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  vatPercent: number;
  serviceChargeEnabled: boolean;
  serviceChargePercent: number;
  defaultLanguage: Language;
  receiptHeader: string;
  receiptFooter: string;
  reservationDefaultDurationMinutes?: number;
  reservationSlotBufferMinutes?: number;
  updatedAt: string;
}

export const UpdateRestaurantSettingsSchema = z.object({
  restaurantName: z.string().trim().min(1, 'Restaurant name is required').max(120),
  phone: z.string().trim().max(40).default(''),
  whatsapp: z.string().trim().max(40).default(''),
  email: z
    .string()
    .trim()
    .max(120)
    .refine((v) => v === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Invalid email address')
    .default(''),
  address: z.string().trim().max(300).default(''),
  vatPercent: z.coerce.number().min(0).max(100),
  serviceChargeEnabled: z.boolean(),
  serviceChargePercent: z.coerce.number().min(0).max(100),
  defaultLanguage: LanguageSchema,
  receiptHeader: z.string().trim().max(400).default(''),
  receiptFooter: z.string().trim().max(400).default(''),
  reservationDefaultDurationMinutes: z.coerce.number().int().min(30).max(480).optional(),
  reservationSlotBufferMinutes: z.coerce.number().int().min(0).max(120).optional(),
});
export type UpdateRestaurantSettingsInput = z.infer<typeof UpdateRestaurantSettingsSchema>;

export const PinCodeSchema = z
  .string()
  .regex(/^\d{4,8}$/, 'PIN must be 4 to 8 numeric digits');

export const CreateStaffSchema = z.object({
  username: z
    .string()
    .trim()
    .min(2, 'Username must be at least 2 characters')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, dots, underscores, or hyphens'),
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  role: StaffRoleSchema,
  pin: PinCodeSchema,
  preferredLanguage: LanguageSchema.default('en'),
});
export type CreateStaffInput = z.infer<typeof CreateStaffSchema>;

export const UpdateStaffSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  role: StaffRoleSchema.optional(),
  isActive: z.boolean().optional(),
  preferredLanguage: LanguageSchema.optional(),
});
export type UpdateStaffInput = z.infer<typeof UpdateStaffSchema>;

export const ChangeStaffPinSchema = z.object({
  pin: PinCodeSchema,
});

export interface RestaurantTable {
  id: string;
  tableNumber: string;
  label: string;
  capacity: number;
  status: TableStatus;
  mergedIntoTableId: string | null;
  mergedIntoTableNumber: string | null;
  mergedChildren: Array<{ id: string; tableNumber: string; label: string }>;
  assignedWaiterId: string | null;
  isActive: boolean;
  version: number;
  qrToken: string;
  qrVersion: number;
  qrRotatedAt: string;
  activeOrderCount: number;
  upcomingReservation?: {
    id: string;
    reservationNumber: string;
    customerName: string;
    reservationDate: string;
    reservationTime: string;
    guestCount: number;
    checkedInAt: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export const CreateTableSchema = z.object({
  tableNumber: z.string().trim().min(1, 'Table number is required').max(20),
  label: z.string().trim().max(80).default(''),
  capacity: z.coerce.number().int().min(1).max(50).default(4),
});
export type CreateTableInput = z.infer<typeof CreateTableSchema>;

export const UpdateTableSchema = z.object({
  tableNumber: z.string().trim().min(1).max(20).optional(),
  label: z.string().trim().max(80).optional(),
  capacity: z.coerce.number().int().min(1).max(50).optional(),
  status: z.enum(['AVAILABLE', 'OCCUPIED', 'RESERVED']).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateTableInput = z.infer<typeof UpdateTableSchema>;

export const MergeTablesSchema = z.object({
  parentTableId: z.string().uuid(),
  childTableIds: z.array(z.string().uuid()).min(1, 'Select at least one table to merge'),
});

export const SeparateTablesSchema = z.object({
  childTableIds: z.array(z.string().uuid()).optional(),
});

export interface ResolvedTableQr {
  tableId: string;
  tableNumber: string;
  label: string;
  capacity: number;
  status: TableStatus;
  effectiveTableId: string;
  effectiveTableNumber: string;
  mergedIntoTableNumber: string | null;
  restaurant: RestaurantSettings;
}

export interface OwnerOverviewMetrics {
  totalOrders: number;
  activeOrders: number;
  completedOrders: number;
  occupiedTables: number;
  availableTables: number;
  mergedTables: number;
  totalActiveTables: number;
  todayRevenue: number;
  pendingPayments: number;
  receivedPayments: number;
  lowStockIngredients: number;
  averageRating: number | null;
  totalReviews: number;
  activeStaffCount: number;
  totalStaffCount: number;
}

export interface AuditLogEntry {
  id: string;
  actorStaffId: string | null;
  actorName: string | null;
  actorRole: StaffRole | null;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
  ipAddress: string | null;
  createdAt: string;
}

// ==========================================
// PHASE 3: MENU MANAGEMENT & CUSTOMER ORDERING
// ==========================================

export interface FoodCategory {
  id: string;
  nameEn: string;
  nameNe: string;
  descriptionEn: string;
  descriptionNe: string;
  imageUrl: string | null;
  sortOrder: number;
  isActive: boolean;
  itemCount?: number;
  createdAt: string;
  updatedAt: string;
}

export const CreateCategorySchema = z.object({
  nameEn: z.string().trim().min(1, 'Category name is required').max(80),
  nameNe: z.string().trim().max(80).default(''),
  descriptionEn: z.string().trim().max(300).default(''),
  descriptionNe: z.string().trim().max(300).default(''),
  imageUrl: z.string().trim().max(300).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(0),
  isActive: z.boolean().default(true),
});
export type CreateCategoryInput = z.infer<typeof CreateCategorySchema>;

export const UpdateCategorySchema = CreateCategorySchema.partial();
export type UpdateCategoryInput = z.infer<typeof UpdateCategorySchema>;

export const ReorderCategoriesSchema = z.object({
  orderedIds: z.array(z.string().uuid()).min(1),
});

export interface MenuItemSize {
  id: string;
  menuItemId: string;
  nameEn: string;
  nameNe: string;
  priceDelta: number;
  isDefault: boolean;
}

export interface MenuItemAddon {
  id: string;
  menuItemId: string;
  groupNameEn: string;
  groupNameNe: string;
  nameEn: string;
  nameNe: string;
  price: number;
  isAvailable: boolean;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  categoryNameEn?: string;
  categoryNameNe?: string;
  nameEn: string;
  nameNe: string;
  descriptionEn: string;
  descriptionNe: string;
  basePrice: number;
  imageUrl: string | null;
  prepTimeMinutes: number;
  spiceEnabled: boolean;
  allowedSpiceLevels: SpiceLevel[];
  isAvailable: boolean;
  isActive: boolean;
  sortOrder: number;
  sizes: MenuItemSize[];
  addons: MenuItemAddon[];
  createdAt: string;
  updatedAt: string;
}

export const MenuItemSizeInputSchema = z.object({
  id: z.string().uuid().optional(),
  nameEn: z.string().trim().min(1, 'Size name is required').max(60),
  nameNe: z.string().trim().max(60).default(''),
  priceDelta: z.coerce.number().min(-100000).max(100000).default(0),
  isDefault: z.boolean().default(false),
});

export const MenuItemAddonInputSchema = z.object({
  id: z.string().uuid().optional(),
  groupNameEn: z.string().trim().min(1).max(60).default('Add-ons'),
  groupNameNe: z.string().trim().max(60).default('थप सामग्री'),
  nameEn: z.string().trim().min(1, 'Add-on name is required').max(80),
  nameNe: z.string().trim().max(80).default(''),
  price: z.coerce.number().min(0).max(100000).default(0),
  isAvailable: z.boolean().default(true),
});

export const SaveMenuItemSchema = z.object({
  categoryId: z.string().uuid('Valid category is required'),
  nameEn: z.string().trim().min(1, 'Food name is required').max(120),
  nameNe: z.string().trim().max(120).default(''),
  descriptionEn: z.string().trim().max(500).default(''),
  descriptionNe: z.string().trim().max(500).default(''),
  basePrice: z.coerce.number().min(0, 'Price must be 0 or greater').max(1000000),
  imageUrl: z.string().trim().max(300).nullable().optional(),
  prepTimeMinutes: z.coerce.number().int().min(0).max(300).default(15),
  spiceEnabled: z.boolean().default(true),
  allowedSpiceLevels: z.array(SpiceLevelSchema).default(['MILD', 'MEDIUM', 'HOT']),
  isAvailable: z.boolean().default(true),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(0).max(9999).default(0),
  sizes: z.array(MenuItemSizeInputSchema).default([]),
  addons: z.array(MenuItemAddonInputSchema).default([]),
});
export type SaveMenuItemInput = z.infer<typeof SaveMenuItemSchema>;

export const UpdateMenuItemSchema = SaveMenuItemSchema.partial();

export interface CustomerSessionProfile {
  id: string;
  tableId: string;
  tableNumber: string;
  effectiveTableId: string;
  effectiveTableNumber: string;
  customerName: string;
  customerPhone: string;
  language: Language;
  createdAt: string;
}

export const StartCustomerSessionSchema = z.object({
  qrToken: z.string().trim().min(16),
  customerName: z.string().trim().min(2, 'Please enter your name').max(80).optional(),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Enter a valid phone number')
    .optional(),
  language: LanguageSchema.default('en'),
});

export const UpdateCustomerSessionDetailsSchema = z.object({
  customerName: z.string().trim().min(2, 'Please enter your name').max(80),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Enter a valid phone number'),
  language: LanguageSchema.optional(),
});

export const CustomerOrderItemSelectionSchema = z.object({
  menuItemId: z.string().uuid(),
  sizeId: z.string().uuid().nullable().optional(),
  spiceLevel: SpiceLevelSchema.nullable().optional(),
  addonIds: z.array(z.string().uuid()).default([]),
  quantity: z.coerce.number().int().min(1).max(50),
  specialInstructions: z.string().trim().max(300).default(''),
});

export const CustomerOrderExpectedItemSchema = z.object({
  menuItemId: z.string().uuid(),
  expectedUnitPrice: z.coerce.number().min(0).optional(),
  expectedAddonsTotal: z.coerce.number().min(0).optional(),
  expectedLineTotal: z.coerce.number().min(0).optional(),
});

export const PlaceCustomerOrderSchema = z.object({
  clientMutationId: z.string().uuid().optional(),
  expectedMenuVersion: z.coerce.number().int().min(1).optional(),
  expectedItems: z.array(CustomerOrderExpectedItemSchema).max(50).optional(),
  customerName: z.string().trim().min(2, 'Your name is required').max(80),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Please enter a valid phone number'),
  items: z.array(CustomerOrderItemSelectionSchema).min(1, 'Your cart is empty').max(50),
});

export interface OrderItemAddonSnapshot {
  id: string;
  groupNameEn: string;
  nameEn: string;
  nameNe: string;
  price: number;
}

export interface CustomerOrderItem {
  id: string;
  menuItemId: string;
  itemNameEn: string;
  itemNameNe: string;
  sizeName: string | null;
  spiceLevel: SpiceLevel | null;
  addons: OrderItemAddonSnapshot[];
  specialInstructions: string;
  quantity: number;
  unitPrice: number;
  addonsTotal: number;
  lineTotal: number;
}

export interface CustomerOrder {
  id: string;
  orderNumber: string;
  tableId: string;
  tableNumber: string;
  customerSessionId: string;
  customerName: string;
  customerPhone: string;
  status: OrderStatus;
  rejectionReason: string | null;
  subtotal: number;
  discountAmount: number;
  vatAmount: number;
  serviceChargeAmount: number;
  totalAmount: number;
  version: number;
  billId?: string | null;
  billStatus?: BillStatus | null;
  isPaid?: boolean;
  items: CustomerOrderItem[];
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
  preparingAt: string | null;
  readyAt: string | null;
  servedAt: string | null;
  completedAt: string | null;
}

// ==========================================
// PHASE 4: KITCHEN & WAITER OPERATIONS
// ==========================================

export interface StaffOrder extends CustomerOrder {
  priorityRank: number;
  assignedChefId: string | null;
  assignedChefName: string | null;
  placedByStaffId: string | null;
  placedByStaffName: string | null;
  servedByStaffId: string | null;
  servedByStaffName: string | null;
  rejectedByStaffId: string | null;
  rejectedAt: string | null;
}

export interface OrderActivityLogEntry {
  id: string;
  orderId: string;
  actorType: 'CUSTOMER' | 'STAFF' | 'SYSTEM';
  actorId: string | null;
  actorName: string;
  action: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface ChefWorkloadSummary {
  chefId: string;
  chefName: string;
  acceptedCount: number;
  preparingCount: number;
  readyCount: number;
  completedTodayCount: number;
}

export interface WaiterOverviewMetrics {
  activeTablesCount: number;
  availableTablesCount: number;
  occupiedTablesCount: number;
  readyOrdersCount: number;
  activeOrdersCount: number;
  recentlyServedCount: number;
}

export const VALID_KITCHEN_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  NEW: ['ACCEPTED', 'REJECTED'],
  ACCEPTED: ['PREPARING', 'REJECTED'],
  PREPARING: ['READY', 'REJECTED'],
  READY: ['COMPLETED'],
  SERVED: ['COMPLETED'],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

export function isValidKitchenTransition(from: OrderStatus, to: OrderStatus): boolean {
  return VALID_KITCHEN_TRANSITIONS[from]?.includes(to) ?? false;
}

export const KitchenTransitionSchema = z.object({
  nextStatus: z.enum(['ACCEPTED', 'PREPARING', 'READY', 'COMPLETED']),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  clientMutationId: z.string().uuid().optional(),
});

export const RejectOrderSchema = z.object({
  reason: z.string().trim().min(3, 'A clear rejection reason is required (min 3 characters)').max(300),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  clientMutationId: z.string().uuid().optional(),
});

export const KitchenPrioritySchema = z.object({
  priorityRank: z.coerce.number().int().min(0).max(100),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  clientMutationId: z.string().uuid().optional(),
});

export const AssignChefSchema = z.object({
  chefId: z.string().uuid(),
});

export const WaiterPlaceOrderSchema = z.object({
  tableId: z.string().uuid('Please select a valid table'),
  clientMutationId: z.string().uuid().optional(),
  expectedMenuVersion: z.coerce.number().int().min(1).optional(),
  expectedItems: z.array(CustomerOrderExpectedItemSchema).max(50).optional(),
  customerName: z.string().trim().min(2, 'Customer name is required').max(80),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Please enter a valid phone number'),
  items: z.array(CustomerOrderItemSelectionSchema).min(1, 'Select at least one dish').max(50),
});

export const WaiterTableOccupancySchema = z.object({
  status: z.enum(['AVAILABLE', 'OCCUPIED', 'RESERVED']),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  clientMutationId: z.string().uuid().optional(),
});

export const WaiterTableAssignSchema = z.object({
  waiterId: z.string().uuid().nullable().optional(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
  clientMutationId: z.string().uuid().optional(),
});

export const WaiterMergeRequestSchema = z.object({
  requestType: z.enum(['MERGE', 'SEPARATE']),
  parentTableId: z.string().uuid(),
  childTableIds: z.array(z.string().uuid()).default([]),
  note: z.string().trim().max(300).default(''),
  clientMutationId: z.string().uuid().optional(),
});

// ==========================================
// PHASE 5: BILLING, PAYMENTS & RECEIPTS
// ==========================================

export interface PaymentMethodConfig {
  method: PaymentMethod;
  isEnabled: boolean;
  displayNameEn: string;
  displayNameNe: string;
  accountName: string;
  accountNumber: string;
  bankName: string;
  qrImageUrl: string | null;
  instructionsEn: string;
  instructionsNe: string;
  updatedAt: string;
}

export const UpdatePaymentConfigSchema = z.object({
  isEnabled: z.boolean(),
  displayNameEn: z.string().trim().min(1).max(60),
  displayNameNe: z.string().trim().min(1).max(60),
  accountName: z.string().trim().max(120).default(''),
  accountNumber: z.string().trim().max(120).default(''),
  bankName: z.string().trim().max(120).default(''),
  qrImageUrl: z.string().trim().max(300).nullable().optional(),
  instructionsEn: z.string().trim().max(400).default(''),
  instructionsNe: z.string().trim().max(400).default(''),
});

export interface DiscountRecord {
  id: string;
  billId: string;
  discountType: DiscountType;
  value: number;
  amountDeducted: number;
  reason: string;
  validUntil: string | null;
  appliedByStaffId: string;
  appliedByName?: string | null;
  createdAt: string;
}

export const ApplyDiscountSchema = z.object({
  discountType: DiscountTypeSchema,
  value: z.coerce.number().positive('Discount value must be greater than 0'),
  reason: z.string().trim().min(2, 'Discount reason is required').max(200),
  validUntil: z.string().datetime().nullable().optional(),
});

export interface PaymentRecord {
  id: string;
  paymentNumber: string;
  billId: string;
  billNumber?: string;
  tableNumber?: string;
  method: PaymentMethod;
  amount: number;
  status: PaymentStatus;
  transactionReference: string;
  evidenceImageUrl: string | null;
  submittedByCustomerSessionId?: string | null;
  submittedByCustomerName: string;
  verifiedByStaffId: string | null;
  verifiedByStaffName?: string | null;
  verificationNote: string;
  verifiedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentVerificationLog {
  id: string;
  paymentId: string;
  action: 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CASH_CONFIRMED';
  actorType: 'CUSTOMER' | 'STAFF';
  actorStaffId: string | null;
  actorStaffName?: string | null;
  note: string;
  createdAt: string;
}

export interface BillSummary {
  id: string;
  billNumber: string;
  billType: BillType;
  tableId: string;
  tableNumber: string;
  customerSessionId: string | null;
  customerName: string;
  orderIds: string[];
  orderNumbers: string[];
  orders: CustomerOrder[];
  subtotal: number;
  discountAmount: number;
  discounts: DiscountRecord[];
  vatPercent: number;
  vatAmount: number;
  serviceChargePercent: number;
  serviceChargeAmount: number;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  status: BillStatus;
  payments: PaymentRecord[];
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const CreateIndividualBillSchema = z.object({
  orderId: z.string().uuid(),
  clientMutationId: z.string().uuid().optional(),
});

export const CreateCombinedBillSchema = z.object({
  tableId: z.string().uuid(),
  orderIds: z.array(z.string().uuid()).min(1, 'Select at least one order'),
  clientMutationId: z.string().uuid().optional(),
});

export const WaiterCheckoutRequestSchema = z.object({
  billType: BillTypeSchema,
  tableId: z.string().uuid(),
  orderIds: z.array(z.string().uuid()).min(1, 'Select at least one order'),
  note: z.string().trim().max(200).default(''),
});

export const SubmitCustomerPaymentSchema = z.object({
  billId: z.string().uuid(),
  method: PaymentMethodSchema,
  amount: z.coerce.number().positive('Payment amount must be greater than 0').optional(),
  transactionReference: z.string().trim().max(120).default(''),
  evidenceImageUrl: z.string().trim().max(300).nullable().optional(),
  clientMutationId: z.string().uuid().optional(),
});

export const VerifyOnlinePaymentSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  note: z.string().trim().max(300).default(''),
});

export const ConfirmCashPaymentSchema = z.object({
  note: z.string().trim().max(300).default('Cash received'),
});

export interface ReceiptDocument {
  receiptNumber: string;
  issuedAt: string;
  restaurant: {
    name: string;
    logoUrl: string | null;
    phone: string;
    whatsapp: string;
    email: string;
    address: string;
    receiptHeader: string;
    receiptFooter: string;
  };
  billNumber: string;
  billType: BillType;
  tableNumber: string;
  customerName: string;
  orderNumbers: string[];
  items: CustomerOrderItem[];
  subtotal: number;
  discountAmount: number;
  serviceChargePercent: number;
  serviceChargeAmount: number;
  vatPercent: number;
  vatAmount: number;
  totalAmount: number;
  paidAmount: number;
  paymentMethod: PaymentMethod | 'MIXED' | 'UNPAID';
  paymentStatus: PaymentStatus | 'UNPAID';
  transactionReference: string;
}

export interface AdminPaymentDashboardSummary {
  totalPaymentsReceived: number;
  pendingPaymentsAmount: number;
  awaitingVerificationCount: number;
  verifiedCount: number;
  rejectedCount: number;
  paidBillsCount: number;
  unpaidBillsCount: number;
  methodBreakdown: Record<PaymentMethod, number>;
}

// ==========================================
// PHASE 6: TABLE RESERVATIONS & FEEDBACK
// ==========================================

export const CreatePublicReservationSchema = z.object({
  clientMutationId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2, 'Full name is required').max(80),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[+\d\s()-]{7,20}$/, 'Please enter a valid phone number'),
  reservationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date (YYYY-MM-DD)'),
  reservationTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Invalid time (HH:MM)'),
  guestCount: z.coerce.number().int().min(1, 'At least 1 guest required').max(50),
  occasion: z.string().trim().max(120).default(''),
  specialNotes: z.string().trim().max(500).default(''),
});
export type CreatePublicReservationInput = z.infer<typeof CreatePublicReservationSchema>;

export const ApproveReservationSchema = z.object({
  tableId: z.string().uuid('Please select an available table'),
  durationMinutes: z.coerce.number().int().min(30).max(480).optional(),
  note: z.string().trim().max(300).default(''),
  overrideConflict: z.boolean().default(false),
  overrideReason: z.string().trim().max(300).default(''),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const RejectReservationSchema = z.object({
  reason: z.string().trim().min(3, 'Rejection reason is required (min 3 characters)').max(300),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const CancelReservationSchema = z.object({
  reason: z.string().trim().min(3, 'Cancellation reason is required (min 3 characters)').max(300),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const AssignReservationTableSchema = z.object({
  tableId: z.string().uuid('Please select a valid table'),
  overrideConflict: z.boolean().default(false),
  overrideReason: z.string().trim().max(300).default(''),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const UpdateReservationDetailsSchema = z.object({
  customerName: z.string().trim().min(2).max(80).optional(),
  customerPhone: z.string().trim().regex(/^[+\d\s()-]{7,20}$/).optional(),
  reservationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reservationTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  guestCount: z.coerce.number().int().min(1).max(50).optional(),
  occasion: z.string().trim().max(120).optional(),
  specialNotes: z.string().trim().max(500).optional(),
  durationMinutes: z.coerce.number().int().min(30).max(480).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const CheckInReservationSchema = z.object({
  tableId: z.string().uuid().optional(),
  overrideConflict: z.boolean().default(false),
  overrideReason: z.string().trim().max(300).default(''),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const UpdateReservationConfigSchema = z.object({
  defaultDurationMinutes: z.coerce.number().int().min(30).max(480),
  slotBufferMinutes: z.coerce.number().int().min(0).max(120),
});

export interface ReservationConfig {
  defaultDurationMinutes: number;
  slotBufferMinutes: number;
}

export interface ReservationStatusHistoryEntry {
  id: string;
  reservationId: string;
  fromStatus: string | null;
  toStatus: string;
  actorType: 'CUSTOMER' | 'STAFF' | 'SYSTEM';
  actorStaffId: string | null;
  actorName: string;
  note: string;
  createdAt: string;
}

export interface ReservationRecord {
  id: string;
  reservationNumber: string;
  reservationType: ReservationType;
  tableId: string | null;
  tableNumber: string | null;
  customerName: string;
  customerPhone: string;
  reservationDate: string;
  reservationTime: string;
  durationMinutes: number;
  guestCount: number;
  occasion: string;
  specialNotes: string;
  status: ReservationStatus;
  reviewedByStaffId: string | null;
  reviewedByStaffName: string | null;
  reviewNote: string;
  reviewedAt: string | null;
  cancellationReason: string;
  checkedInAt: string | null;
  checkedInByStaffId: string | null;
  checkedInByStaffName: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PublicReservationStatusView {
  id: string;
  reservationNumber: string;
  customerName: string;
  reservationDate: string;
  reservationTime: string;
  durationMinutes: number;
  guestCount: number;
  occasion: string;
  specialNotes: string;
  status: ReservationStatus;
  tableNumber: string | null;
  reviewNote: string;
  cancellationReason: string;
  checkedInAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const StarRatingSchema = z.coerce.number().int().min(1).max(5);

export const SubmitCustomerFeedbackItemSchema = z.object({
  menuItemId: z.string().uuid(),
  rating: StarRatingSchema,
  comment: z.string().trim().max(300).default(''),
});

export const SubmitCustomerFeedbackSchema = z.object({
  orderId: z.string().uuid(),
  overallRating: StarRatingSchema,
  tasteRating: StarRatingSchema,
  qualityRating: StarRatingSchema,
  presentationRating: StarRatingSchema,
  serviceRating: StarRatingSchema,
  ambienceRating: StarRatingSchema,
  comment: z.string().trim().max(1000).default(''),
  itemRatings: z.array(SubmitCustomerFeedbackItemSchema).default([]),
});
export type SubmitCustomerFeedbackInput = z.infer<typeof SubmitCustomerFeedbackSchema>;

export const UpdateFeedbackStatusSchema = z.object({
  status: z.enum(['PUBLISHED', 'HIDDEN']),
});

export interface MenuItemFeedbackRecord {
  id: string;
  menuItemId: string;
  itemNameEn: string;
  itemNameNe: string;
  rating: number;
  comment: string;
}

export interface CustomerFeedbackRecord {
  id: string;
  orderId: string;
  orderNumber: string;
  tableNumber: string;
  customerName: string;
  overallRating: number;
  tasteRating: number;
  qualityRating: number;
  presentationRating: number;
  serviceRating: number;
  ambienceRating: number;
  comment: string;
  status: 'PUBLISHED' | 'HIDDEN';
  itemRatings: MenuItemFeedbackRecord[];
  createdAt: string;
}

export interface FoodItemRatingSummary {
  menuItemId: string;
  itemNameEn: string;
  itemNameNe: string;
  averageRating: number;
  reviewCount: number;
}

export interface AdminFeedbackDashboardSummary {
  totalReviews: number;
  averageOverall: number | null;
  averageTaste: number | null;
  averageQuality: number | null;
  averagePresentation: number | null;
  averageService: number | null;
  averageAmbience: number | null;
  itemSummaries: FoodItemRatingSummary[];
  reviews: CustomerFeedbackRecord[];
}

// ==========================================
// PHASE 7: INVENTORY, FINANCIAL REPORTS,
// NOTIFICATIONS & ORDER CHANGE REQUESTS
// ==========================================

export const STANDARD_INGREDIENT_UNITS = [
  'kg',
  'g',
  'litre',
  'ml',
  'pieces',
  'packets',
] as const;

export const InventoryMovementTypeSchema = z.enum(['ADDITION', 'REDUCTION', 'CORRECTION']);
export type InventoryMovementType = z.infer<typeof InventoryMovementTypeSchema>;

export const CreateIngredientSchema = z.object({
  nameEn: z.string().trim().min(2, 'Ingredient name (English) is required').max(100),
  nameNe: z.string().trim().max(100).default(''),
  unit: z.string().trim().min(1, 'Unit is required').max(30),
  currentQuantity: z.coerce.number().min(0, 'Stock quantity cannot be negative').max(1_000_000),
  minThreshold: z.coerce.number().min(0, 'Minimum threshold cannot be negative').max(1_000_000),
  isActive: z.boolean().default(true),
  notes: z.string().trim().max(300).default(''),
});

export const UpdateIngredientSchema = z.object({
  nameEn: z.string().trim().min(2).max(100).optional(),
  nameNe: z.string().trim().max(100).optional(),
  unit: z.string().trim().min(1).max(30).optional(),
  minThreshold: z.coerce.number().min(0).max(1_000_000).optional(),
  isActive: z.boolean().optional(),
  notes: z.string().trim().max(300).optional(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export const AdjustStockSchema = z.object({
  movementType: InventoryMovementTypeSchema,
  quantity: z.coerce.number().min(0, 'Quantity must be non-negative').max(1_000_000),
  reason: z.string().trim().min(2, 'A clear adjustment reason is required').max(240),
  clientMutationId: z.string().uuid().optional(),
  expectedVersion: z.coerce.number().int().min(1).optional(),
});

export interface IngredientRecord {
  id: string;
  nameEn: string;
  nameNe: string;
  unit: string;
  currentQuantity: number;
  minThreshold: number;
  isActive: boolean;
  isLowStock: boolean;
  notes: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryMovementRecord {
  id: string;
  ingredientId: string;
  ingredientNameEn?: string;
  ingredientNameNe?: string;
  unit?: string;
  movementType: InventoryMovementType;
  deltaQuantity: number;
  previousQuantity: number;
  newQuantity: number;
  reason: string;
  actorStaffId: string | null;
  actorStaffName: string | null;
  createdAt: string;
}

export interface LowStockAlertRecord {
  id: string;
  ingredientId: string;
  ingredientNameEn: string;
  ingredientNameNe: string;
  unit: string;
  currentQuantity: number;
  thresholdQuantity: number;
  triggeredQuantity: number;
  status: 'ACTIVE' | 'RESOLVED';
  triggeredAt: string;
  resolvedAt: string | null;
  updatedAt: string;
}

export const ReportPeriodTypeSchema = z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY', 'CUSTOM']);
export type ReportPeriodType = z.infer<typeof ReportPeriodTypeSchema>;

export const FinancialReportQuerySchema = z.object({
  period: ReportPeriodTypeSchema.default('DAILY'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date (YYYY-MM-DD)').optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid start date (YYYY-MM-DD)').optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid end date (YYYY-MM-DD)').optional(),
  paymentMethod: PaymentMethodSchema.optional(),
  billStatus: z.enum(['UNPAID', 'PARTIALLY_PAID', 'PAID']).optional(),
});

export interface FinancialReportSummary {
  period: ReportPeriodType;
  startDate: string;
  endDate: string;
  timezoneRule: string;
  filters: {
    paymentMethod: PaymentMethod | null;
    billStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' | null;
  };
  grossSales: number;
  discountsTotal: number;
  netSalesBeforeTax: number;
  serviceChargesCollected: number;
  vatCollected: number;
  serviceChargesBilled: number;
  vatBilled: number;
  totalBilledSales: number;
  totalPaymentsReceived: number;
  pendingPaymentsAmount: number;
  unpaidBillsAmount: number;
  unpaidBillsCount: number;
  paidBillsCount: number;
  voidedBillsCount: number;
  voidedBillsExcludedAmount: number;
  rejectedPaymentsExcludedCount: number;
  rejectedPaymentsExcludedAmount: number;
  refundPendingTotal: number;
  additionalPaymentDueTotal: number;
  orderCount: number;
  averageOrderValue: number;
  paymentMethodBreakdown: Record<PaymentMethod, number>;
  dailySeries: Array<{
    date: string;
    grossSales: number;
    paymentsReceived: number;
    billCount: number;
  }>;
}

export interface NotificationRecord {
  id: string;
  targetRole: StaffRole | null;
  targetStaffId: string | null;
  targetCustomerSessionId: string | null;
  type: string;
  titleEn: string;
  titleNe: string;
  messageEn: string;
  messageNe: string;
  payload: Record<string, unknown>;
  entityType: string | null;
  entityId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export const OrderChangeRequestTypeSchema = z.enum(['CANCEL', 'MODIFY']);
export type OrderChangeRequestType = z.infer<typeof OrderChangeRequestTypeSchema>;

export const OrderChangeRequestStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED']);
export type OrderChangeRequestStatus = z.infer<typeof OrderChangeRequestStatusSchema>;

export const CreateOrderChangeRequestSchema = z
  .object({
    requestType: OrderChangeRequestTypeSchema,
    reason: z.string().trim().min(3, 'Please provide a reason (at least 3 characters)').max(300),
    items: z.array(CustomerOrderItemSelectionSchema).max(50).optional(),
    clientMutationId: z.string().uuid().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.requestType === 'MODIFY' && (!val.items || val.items.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: 'Select at least one dish for an order modification request',
      });
    }
  });

export const DecideOrderChangeRequestSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    decisionNote: z.string().trim().max(300).default(''),
    expectedVersion: z.coerce.number().int().min(1).optional(),
  })
  .superRefine((val, ctx) => {
    if (val.decision === 'REJECT' && val.decisionNote.trim().length < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['decisionNote'],
        message: 'A clear rejection reason is required (min 3 characters)',
      });
    }
  });

export interface OrderChangeRequestSnapshot {
  status: OrderStatus;
  subtotal: number;
  discountAmount: number;
  serviceChargeAmount: number;
  vatAmount: number;
  totalAmount: number;
  items: CustomerOrderItem[];
}

export interface OrderChangeRequestHistoryEntry {
  id: string;
  requestId: string;
  orderId: string;
  action: 'SUBMITTED' | 'APPROVED' | 'REJECTED';
  actorType: 'CUSTOMER' | 'STAFF' | 'SYSTEM';
  actorStaffId: string | null;
  actorName: string;
  note: string;
  createdAt: string;
}

export type FinancialAdjustmentType =
  | 'REFUND_PENDING'
  | 'ADDITIONAL_PAYMENT_DUE'
  | 'BILL_VOIDED'
  | 'BILL_RECALCULATED';

export interface FinancialAdjustmentRecord {
  id: string;
  adjustmentNumber: string;
  billId: string | null;
  billNumber?: string | null;
  orderId: string | null;
  orderNumber?: string | null;
  requestId: string | null;
  adjustmentType: FinancialAdjustmentType;
  amount: number;
  previousTotal: number;
  newTotal: number;
  verifiedPaidAmount: number;
  status: 'PENDING' | 'SETTLED' | 'CLOSED';
  note: string;
  createdByStaffId: string | null;
  createdByStaffName?: string | null;
  settledByStaffId: string | null;
  settledByStaffName?: string | null;
  createdAt: string;
  settledAt: string | null;
}

export interface OrderChangeRequestRecord {
  id: string;
  requestNumber: string;
  orderId: string;
  orderNumber: string;
  tableId: string;
  tableNumber: string;
  customerSessionId: string | null;
  customerName: string;
  orderStatus: OrderStatus;
  billId: string | null;
  billStatus: BillStatus | null;
  requestType: OrderChangeRequestType;
  reason: string;
  previousSnapshot: OrderChangeRequestSnapshot;
  proposedSnapshot: OrderChangeRequestSnapshot;
  resultingSnapshot: OrderChangeRequestSnapshot | null;
  status: OrderChangeRequestStatus;
  reviewedByStaffId: string | null;
  reviewedByStaffName: string | null;
  reviewedByRole: StaffRole | null;
  reviewNote: string;
  reviewedAt: string | null;
  financialAdjustmentId: string | null;
  financialAdjustment: FinancialAdjustmentRecord | null;
  orderVersionAtRequest: number;
  version: number;
  history?: OrderChangeRequestHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

// ==========================================
// PHASE 8: OFFLINE-FIRST PWA & MULTI-DEVICE SYNC
// ==========================================

export type SyncMutationStatus =
  | 'QUEUED'
  | 'SYNCING'
  | 'SYNCED'
  | 'CONFLICT'
  | 'FAILED'
  | 'CANCELLED';

export type SyncOperationType =
  | 'CUSTOMER_ORDER_CREATE'
  | 'WAITER_ORDER_CREATE'
  | 'KITCHEN_CLAIM'
  | 'KITCHEN_TRANSITION'
  | 'KITCHEN_REJECT'
  | 'KITCHEN_PRIORITY'
  | 'WAITER_MARK_SERVED'
  | 'WAITER_TABLE_OCCUPANCY'
  | 'WAITER_TABLE_ASSIGN'
  | 'WAITER_MERGE_REQUEST'
  | 'INVENTORY_ADJUST'
  | 'RESERVATION_CREATE'
  | 'ORDER_CHANGE_REQUEST_CREATE';

export type SyncConflictType =
  | 'MENU_PRICE_CHANGED'
  | 'MENU_ITEM_UNAVAILABLE'
  | 'VERSION_MISMATCH'
  | 'INVALID_STATUS_TRANSITION'
  | 'TABLE_CONFLICT'
  | 'INVENTORY_CONFLICT'
  | 'RESERVATION_CONFLICT'
  | 'AUTH_REVOKED'
  | 'DUPLICATE_CONFLICT'
  | 'FINANCIAL_BLOCKED';

export interface SyncConflictDetail {
  conflictType: SyncConflictType;
  message: string;
  affectedEntityType: string;
  affectedEntityId: string;
  localAttempt: Record<string, unknown>;
  authoritativeState: Record<string, unknown> | null;
  resolutions: Array<'ACCEPT_SERVER' | 'REVIEW_AND_RESUBMIT' | 'DISMISS'>;
}

export const ResolveSyncConflictSchema = z.object({
  clientMutationId: z.string().uuid(),
  entityType: z.string().trim().min(1).max(60),
  entityId: z.string().trim().min(1).max(120),
  operation: z.string().trim().min(1).max(80),
  conflictType: z.string().trim().min(1).max(80),
  resolution: z.enum(['ACCEPT_SERVER', 'REVIEW_AND_RESUBMIT', 'DISMISS']),
  note: z.string().trim().max(300).default(''),
});

export interface PublicMenuSnapshot {
  menuVersion: number;
  categories: FoodCategory[];
  items: MenuItem[];
  billingConfig: {
    vatPercent: number;
    serviceChargeEnabled: boolean;
    serviceChargePercent: number;
  };
}

