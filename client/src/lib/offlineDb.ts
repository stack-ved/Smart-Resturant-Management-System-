import Dexie, { type Table } from 'dexie';
import type {
  CustomerOrder,
  FoodCategory,
  IngredientRecord,
  InventoryMovementRecord,
  MenuItem,
  NotificationRecord,
  OrderChangeRequestRecord,
  OwnerOverviewMetrics,
  ReservationRecord,
  ResolvedTableQr,
  RestaurantSettings,
  StaffOrder,
  StaffRole,
  SyncConflictDetail,
  SyncMutationStatus,
  SyncOperationType,
} from '@rms/shared';
import type { CustomerCartItem } from '../components/customer/types';

export interface SyncOutboxItem {
  id?: number;
  clientMutationId: string;
  entityType: string;
  entityId: string;
  operation: SyncOperationType;
  payloadJson: string;
  actorType: 'CUSTOMER' | 'STAFF' | 'PUBLIC';
  actorId: string | null;
  actorRole: StaffRole | null;
  customerSessionId: string | null;
  qrToken: string | null;
  expectedVersion: number | null;
  menuVersion: number | null;
  dependencyIds: string[];
  status: SyncMutationStatus;
  lastError: string | null;
  conflictDetail: SyncConflictDetail | null;
  serverResponseJson: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LocalMetaRecord {
  key: string;
  valueJson: string;
  updatedAt: string;
}

export interface CachedMenuSnapshot {
  key: 'public' | 'waiter';
  menuVersion: number;
  categories: FoodCategory[];
  items: MenuItem[];
  billingConfig: {
    vatPercent: number;
    serviceChargeEnabled: boolean;
    serviceChargePercent: number;
  };
  updatedAt: string;
}

export interface CachedResolvedTable extends ResolvedTableQr {
  qrToken: string;
  cachedAt: string;
}

export interface CachedTablesSnapshot {
  scopeKey: string;
  tables: unknown[];
  updatedAt: string;
}

export interface CachedCustomerSessionRecord {
  qrToken: string;
  sessionId: string;
  tableId: string;
  tableNumber: string;
  effectiveTableId: string;
  effectiveTableNumber: string;
  customerName: string;
  customerPhone: string;
  language: 'en' | 'ne';
  createdAt: string;
  updatedAt: string;
}

export interface CachedCustomerCartRecord {
  sessionKey: string;
  qrToken: string;
  customerSessionId: string;
  items: CustomerCartItem[];
  updatedAt: string;
}

export interface CachedNotificationRecord extends NotificationRecord {
  scopeKey: string;
}

export interface CachedAdminOverview extends OwnerOverviewMetrics {
  id: string;
  updatedAt: string;
}

export class RestaurantOfflineDb extends Dexie {
  settings!: Table<RestaurantSettings, string>;
  menuSnapshots!: Table<CachedMenuSnapshot, string>;
  resolvedTables!: Table<CachedResolvedTable, string>;
  tablesSnapshot!: Table<CachedTablesSnapshot, string>;
  customerSessions!: Table<CachedCustomerSessionRecord, string>;
  customerCarts!: Table<CachedCustomerCartRecord, string>;
  customerOrders!: Table<CustomerOrder, string>;
  staffOrders!: Table<StaffOrder, string>;
  orderRequests!: Table<OrderChangeRequestRecord, string>;
  reservations!: Table<ReservationRecord, string>;
  inventory!: Table<IngredientRecord, string>;
  inventoryMovements!: Table<InventoryMovementRecord, string>;
  notifications!: Table<CachedNotificationRecord, string>;
  adminOverview!: Table<CachedAdminOverview, string>;
  syncOutbox!: Table<SyncOutboxItem, number>;
  meta!: Table<LocalMetaRecord, string>;

  constructor(dbName = 'rms_offline_db') {
    super(dbName);

    this.version(1).stores({
      settings: 'id',
      syncOutbox: '++id, clientMutationId, entityType, status, createdAt',
      meta: 'key',
    });

    this.version(2)
      .stores({
        settings: 'id',
        menuSnapshots: 'key, updatedAt',
        resolvedTables: 'qrToken, tableId, cachedAt',
        tablesSnapshot: 'scopeKey, updatedAt',
        customerSessions: 'qrToken, sessionId, tableId',
        customerCarts: 'sessionKey, qrToken, customerSessionId',
        customerOrders: 'id, customerSessionId, tableId, status, updatedAt',
        staffOrders: 'id, tableId, status, updatedAt',
        orderRequests: 'id, orderId, customerSessionId, status',
        reservations: 'id, reservationDate, status',
        inventory: 'id, isActive',
        inventoryMovements: 'id, ingredientId, createdAt',
        notifications: 'id, scopeKey, isRead, createdAt',
        adminOverview: 'id',
        syncOutbox:
          '++id, &clientMutationId, entityType, entityId, operation, status, actorType, actorId, customerSessionId, createdAt',
        meta: 'key',
      })
      .upgrade(async (tx) => {
        const outbox = tx.table('syncOutbox');
        await outbox.toCollection().modify((item: Record<string, unknown>) => {
          if (item.status === 'PENDING') {
            item.status = 'QUEUED';
          }
          item.actorType = item.actorType ?? 'PUBLIC';
          item.actorId = item.actorId ?? null;
          item.actorRole = item.actorRole ?? null;
          item.customerSessionId = item.customerSessionId ?? null;
          item.qrToken = item.qrToken ?? null;
          item.expectedVersion = item.expectedVersion ?? null;
          item.menuVersion = item.menuVersion ?? null;
          item.dependencyIds = item.dependencyIds ?? [];
          item.lastError = item.lastError ?? (item.conflictReason as string | null) ?? null;
          item.conflictDetail = item.conflictDetail ?? null;
          item.serverResponseJson = item.serverResponseJson ?? null;
          item.nextRetryAt = item.nextRetryAt ?? null;
          item.updatedAt = item.updatedAt ?? item.createdAt ?? new Date().toISOString();
        });
      });
  }
}

export const offlineDb = new RestaurantOfflineDb();

export async function getMetaValue<T>(key: string, db = offlineDb): Promise<T | null> {
  try {
    const row = await db.meta.get(key);
    if (!row) return null;
    return JSON.parse(row.valueJson) as T;
  } catch {
    return null;
  }
}

export async function setMetaValue<T>(key: string, value: T, db = offlineDb): Promise<void> {
  await db.meta.put({
    key,
    valueJson: JSON.stringify(value),
    updatedAt: new Date().toISOString(),
  });
}
