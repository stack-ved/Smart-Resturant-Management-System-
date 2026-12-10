import type {
  StaffRole,
  SyncConflictDetail,
  SyncOperationType,
} from '@rms/shared';
import {
  getMetaValue,
  offlineDb,
  setMetaValue,
  type RestaurantOfflineDb,
  type SyncOutboxItem,
} from './offlineDb';

const BLOCKED_FINANCIAL_OPERATIONS = new Set<string>([
  'CONFIRM_CASH_PAYMENT',
  'VERIFY_ONLINE_PAYMENT',
  'SETTLE_REFUND',
  'ISSUE_PAID_RECEIPT',
  'APPLY_DISCOUNT',
]);

export const ACTIVE_QUEUE_STATUSES = ['QUEUED', 'SYNCING', 'CONFLICT', 'FAILED'] as const;

export function isNetworkConnectivityError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (err instanceof TypeError) {
    return true;
  }
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('network request failed') ||
      msg.includes('load failed') ||
      msg.includes('err_internet_disconnected')
    ) {
      return true;
    }
  }
  return false;
}

export async function verifyServerHealth(timeoutMs = 3500): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: controller?.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface EnqueueMutationInput {
  clientMutationId?: string;
  entityType: string;
  entityId: string;
  operation: SyncOperationType | string;
  payload: Record<string, unknown>;
  actorType: 'CUSTOMER' | 'STAFF' | 'PUBLIC';
  actorId?: string | null;
  actorRole?: StaffRole | null;
  customerSessionId?: string | null;
  qrToken?: string | null;
  expectedVersion?: number | null;
  menuVersion?: number | null;
  dependencyIds?: string[];
}

export async function enqueueOfflineMutation(
  input: EnqueueMutationInput,
  db: RestaurantOfflineDb = offlineDb
): Promise<SyncOutboxItem> {
  if (BLOCKED_FINANCIAL_OPERATIONS.has(input.operation)) {
    throw new Error(
      'Financial confirmations, online payment verifications, and refund settlements are strictly blocked offline.'
    );
  }

  const now = new Date().toISOString();
  const clientMutationId = input.clientMutationId ?? crypto.randomUUID();
  const existing = await db.syncOutbox
    .where('clientMutationId')
    .equals(clientMutationId)
    .first();

  if (existing) {
    return existing;
  }

  const item: SyncOutboxItem = {
    clientMutationId,
    entityType: input.entityType,
    entityId: input.entityId,
    operation: input.operation as SyncOperationType,
    payloadJson: JSON.stringify(input.payload),
    actorType: input.actorType,
    actorId: input.actorId ?? null,
    actorRole: input.actorRole ?? null,
    customerSessionId: input.customerSessionId ?? null,
    qrToken: input.qrToken ?? null,
    expectedVersion: input.expectedVersion ?? null,
    menuVersion: input.menuVersion ?? null,
    dependencyIds: input.dependencyIds ?? [],
    status: 'QUEUED',
    lastError: null,
    conflictDetail: null,
    serverResponseJson: null,
    retryCount: 0,
    nextRetryAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const id = await db.syncOutbox.add(item);
  const saved = { ...item, id };

  if (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    'SyncManager' in window
  ) {
    navigator.serviceWorker.ready
      .then((reg) => {
        const syncReg = reg as ServiceWorkerRegistration & {
          sync?: { register: (tag: string) => Promise<void> };
        };
        return syncReg.sync?.register('rms-sync-outbox');
      })
      .catch(() => undefined);
  }

  return saved;
}

function buildRequestSpec(item: SyncOutboxItem): {
  url: string;
  method: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
} {
  const payload = JSON.parse(item.payloadJson) as Record<string, unknown>;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (item.actorType === 'CUSTOMER' && item.qrToken) {
    const token =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(`rms_cust_session_${item.qrToken}`)
        : null;
    if (token) {
      headers['X-Customer-Session'] = token;
    }
  }

  const withIdem = {
    ...payload,
    clientMutationId: item.clientMutationId,
    ...(item.expectedVersion !== null && payload.expectedVersion === undefined
      ? { expectedVersion: item.expectedVersion }
      : {}),
  };

  switch (item.operation) {
    case 'CUSTOMER_ORDER_CREATE':
      return { url: '/api/public/orders', method: 'POST', body: withIdem, headers };
    case 'WAITER_ORDER_CREATE':
      return { url: '/api/waiter/orders', method: 'POST', body: withIdem, headers };
    case 'KITCHEN_CLAIM':
      return { url: `/api/kitchen/orders/${item.entityId}/claim`, method: 'POST', body: withIdem, headers };
    case 'KITCHEN_TRANSITION':
      return {
        url: `/api/kitchen/orders/${item.entityId}/transition`,
        method: 'POST',
        body: withIdem,
        headers,
      };
    case 'KITCHEN_REJECT':
      return { url: `/api/kitchen/orders/${item.entityId}/reject`, method: 'POST', body: withIdem, headers };
    case 'KITCHEN_PRIORITY':
      return {
        url: `/api/kitchen/orders/${item.entityId}/priority`,
        method: 'PATCH',
        body: withIdem,
        headers,
      };
    case 'WAITER_MARK_SERVED':
      return { url: `/api/waiter/orders/${item.entityId}/serve`, method: 'POST', body: withIdem, headers };
    case 'WAITER_TABLE_OCCUPANCY':
      return {
        url: `/api/waiter/tables/${item.entityId}/occupancy`,
        method: 'PATCH',
        body: withIdem,
        headers,
      };
    case 'WAITER_TABLE_ASSIGN':
      return {
        url: `/api/waiter/tables/${item.entityId}/assign-waiter`,
        method: 'POST',
        body: withIdem,
        headers,
      };
    case 'WAITER_MERGE_REQUEST':
      return { url: '/api/waiter/tables/merge-request', method: 'POST', body: withIdem, headers };
    case 'INVENTORY_ADJUST':
      return {
        url: `/api/admin/inventory/ingredients/${item.entityId}/adjust`,
        method: 'POST',
        body: withIdem,
        headers,
      };
    case 'RESERVATION_CREATE':
      return { url: '/api/public/reservations', method: 'POST', body: withIdem, headers };
    case 'ORDER_CHANGE_REQUEST_CREATE':
      return {
        url: `/api/public/orders/${item.entityId}/requests`,
        method: 'POST',
        body: withIdem,
        headers,
      };
    default:
      throw new Error(`Unsupported offline operation: ${String(item.operation)}`);
  }
}

export interface SyncProcessSummary {
  reachable: boolean;
  syncedCount: number;
  conflictCount: number;
  failedCount: number;
  pendingCount: number;
  lastSyncedAt: string | null;
}

const syncLocks = new WeakMap<RestaurantOfflineDb, Promise<SyncProcessSummary>>();

export async function processSyncQueue(
  options: {
    db?: RestaurantOfflineDb;
    forceRetryFailed?: boolean;
    skipHealthCheck?: boolean;
  } = {}
): Promise<SyncProcessSummary> {
  const db = options.db ?? offlineDb;
  const existingLock = syncLocks.get(db);
  if (existingLock) {
    return existingLock;
  }

  const runPromise = (async (): Promise<SyncProcessSummary> => {
    const reachable = options.skipHealthCheck ? true : await verifyServerHealth();
    if (!reachable) {
      const [pendingCount, conflictCount, failedCount, lastSyncedAt] = await Promise.all([
        db.syncOutbox.where('status').anyOf(['QUEUED', 'SYNCING']).count(),
        db.syncOutbox.where('status').equals('CONFLICT').count(),
        db.syncOutbox.where('status').equals('FAILED').count(),
        getMetaValue<string>('last_synced_at', db),
      ]);
      return { reachable: false, syncedCount: 0, conflictCount, failedCount, pendingCount, lastSyncedAt };
    }

    const eligibleStatuses = options.forceRetryFailed
      ? ['QUEUED', 'SYNCING', 'FAILED']
      : ['QUEUED', 'SYNCING'];

    const candidates = await db.syncOutbox
      .where('status')
      .anyOf(eligibleStatuses)
      .sortBy('createdAt');

    let syncedCount = 0;
    let stopDrainingForOffline = false;
    const nowMs = Date.now();

    for (const item of candidates) {
      if (stopDrainingForOffline) break;
      if (!item.id) continue;

      if (!options.forceRetryFailed && item.nextRetryAt && new Date(item.nextRetryAt).getTime() > nowMs) {
        continue;
      }

      if (item.dependencyIds.length > 0) {
        const blockingDeps = await db.syncOutbox
          .where('clientMutationId')
          .anyOf(item.dependencyIds)
          .filter((dep) => dep.status !== 'SYNCED')
          .count();
        if (blockingDeps > 0) {
          continue;
        }
      }

      if (BLOCKED_FINANCIAL_OPERATIONS.has(item.operation)) {
        await db.syncOutbox.update(item.id, {
          status: 'FAILED',
          lastError: 'Financial confirmation cannot be executed offline.',
          updatedAt: new Date().toISOString(),
        });
        continue;
      }

      await db.syncOutbox.update(item.id, {
        status: 'SYNCING',
        updatedAt: new Date().toISOString(),
      });

      try {
        const spec = buildRequestSpec(item);
        const res = await fetch(spec.url, {
          method: spec.method,
          headers: spec.headers,
          body: JSON.stringify(spec.body),
          credentials: 'include',
        });

        const text = await res.text();
        const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
        const updatedAt = new Date().toISOString();

        if (res.ok) {
          await db.syncOutbox.update(item.id, {
            status: 'SYNCED',
            lastError: null,
            conflictDetail: null,
            serverResponseJson: JSON.stringify(data),
            updatedAt,
          });
          await setMetaValue('last_synced_at', updatedAt, db);
          syncedCount += 1;

          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('rms:sync-applied', {
                detail: { item: { ...item, status: 'SYNCED' }, response: data },
              })
            );
          }
          continue;
        }

        if (res.status >= 500) {
          const nextRetry = item.retryCount + 1;
          const backoffMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(nextRetry, 5)));
          await db.syncOutbox.update(item.id, {
            status: 'QUEUED',
            retryCount: nextRetry,
            nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
            lastError: String(data?.error ?? `Temporary server error (${res.status})`),
            updatedAt,
          });
          continue;
        }

        if (res.status === 401 || res.status === 403) {
          const detail: SyncConflictDetail = (data?.conflict as SyncConflictDetail | undefined) ?? {
            conflictType: 'AUTH_REVOKED',
            message: String(
              data?.error ?? 'Session or permission was revoked. Re-authenticate before retrying.'
            ),
            affectedEntityType: item.entityType,
            affectedEntityId: item.entityId,
            localAttempt: JSON.parse(item.payloadJson),
            authoritativeState: null,
            resolutions: ['DISMISS'],
          };
          await db.syncOutbox.update(item.id, {
            status: 'CONFLICT',
            lastError: detail.message,
            conflictDetail: detail,
            updatedAt,
          });
          continue;
        }

        if (res.status === 409) {
          const detail: SyncConflictDetail = (data?.conflict as SyncConflictDetail | undefined) ?? {
            conflictType: 'VERSION_MISMATCH',
            message: String(data?.error ?? 'Server data changed while offline.'),
            affectedEntityType: item.entityType,
            affectedEntityId: item.entityId,
            localAttempt: JSON.parse(item.payloadJson),
            authoritativeState: null,
            resolutions: ['ACCEPT_SERVER', 'REVIEW_AND_RESUBMIT'],
          };
          await db.syncOutbox.update(item.id, {
            status: 'CONFLICT',
            lastError: detail.message,
            conflictDetail: detail,
            updatedAt,
          });
          continue;
        }

        // Permanent validation/business error (400, 404, etc.) — no endless retries
        await db.syncOutbox.update(item.id, {
          status: 'FAILED',
          lastError: String(data?.error ?? `Request rejected (${res.status})`),
          updatedAt,
        });
      } catch (err) {
        const updatedAt = new Date().toISOString();
        if (isNetworkConnectivityError(err)) {
          const nextRetry = item.retryCount + 1;
          const backoffMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(nextRetry, 5)));
          await db.syncOutbox.update(item.id, {
            status: 'QUEUED',
            retryCount: nextRetry,
            nextRetryAt: new Date(Date.now() + backoffMs).toISOString(),
            lastError: 'Network unavailable — waiting for reconnection',
            updatedAt,
          });
          stopDrainingForOffline = true;
        } else {
          await db.syncOutbox.update(item.id, {
            status: 'FAILED',
            lastError: err instanceof Error ? err.message : 'Unexpected sync error',
            updatedAt,
          });
        }
      }
    }

    const [pendingCount, conflictCount, failedCount, lastSyncedAt] = await Promise.all([
      db.syncOutbox.where('status').anyOf(['QUEUED', 'SYNCING']).count(),
      db.syncOutbox.where('status').equals('CONFLICT').count(),
      db.syncOutbox.where('status').equals('FAILED').count(),
      getMetaValue<string>('last_synced_at', db),
    ]);

    return {
      reachable: !stopDrainingForOffline,
      syncedCount,
      conflictCount,
      failedCount,
      pendingCount,
      lastSyncedAt,
    };
  })();

  syncLocks.set(db, runPromise);
  try {
    return await runPromise;
  } finally {
    syncLocks.delete(db);
  }
}

export async function resolveOutboxConflict(
  clientMutationId: string,
  resolution: 'ACCEPT_SERVER' | 'REVIEW_AND_RESUBMIT' | 'DISMISS',
  note = '',
  db: RestaurantOfflineDb = offlineDb
): Promise<SyncOutboxItem | null> {
  const item = await db.syncOutbox.where('clientMutationId').equals(clientMutationId).first();
  if (!item || !item.id) return null;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (item.actorType === 'CUSTOMER' && item.qrToken && typeof localStorage !== 'undefined') {
    const token = localStorage.getItem(`rms_cust_session_${item.qrToken}`);
    if (token) headers['X-Customer-Session'] = token;
  }

  try {
    await fetch('/api/sync/conflicts/resolve', {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({
        clientMutationId,
        entityType: item.entityType,
        entityId: item.entityId,
        operation: item.operation,
        conflictType: item.conflictDetail?.conflictType ?? 'VERSION_MISMATCH',
        resolution,
        note,
      }),
    });
  } catch {
    // Allow local resolution dismissal/resubmission even if temporarily offline
  }

  await db.syncOutbox.update(item.id, {
    status: 'CANCELLED',
    updatedAt: new Date().toISOString(),
  });

  return item;
}
