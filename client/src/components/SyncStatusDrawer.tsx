import { AlertTriangle, CheckCircle2, Clock, RefreshCw, Trash2, Wifi, WifiOff, X } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useNetwork } from '../context/NetworkContext';

interface Props {
  open: boolean;
  onClose: () => void;
  onReviewOrderConflict?: (payload: Record<string, unknown>, clientMutationId: string) => void;
}

export function SyncStatusDrawer({ open, onClose, onReviewOrderConflict }: Props) {
  const { t } = useI18n();
  const {
    isOnline,
    syncState,
    pendingOutboxCount,
    conflictCount,
    failedCount,
    lastSyncedAt,
    outboxItems,
    checkConnection,
    triggerSync,
    resolveConflict,
    discardQueuedItem,
  } = useNetwork();

  if (!open) return null;

  const statusText = {
    ONLINE: t.offlineSync.statusOnline,
    OFFLINE: t.offlineSync.statusOffline,
    PENDING_SYNC: t.offlineSync.statusPendingSync,
    SYNCING: t.offlineSync.statusSyncing,
    SYNC_FAILED: t.offlineSync.statusSyncFailed,
  }[syncState];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4"
      data-testid="sync-status-drawer"
    >
      <div className="w-full max-w-xl rounded-3xl border border-stone-200 bg-white p-5 shadow-2xl max-h-[88vh] flex flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-3">
          <div>
            <h2 className="font-display text-xl font-bold text-stone-900">
              {t.offlineSync.title}
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-stone-600">
              {isOnline ? (
                <Wifi className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <WifiOff className="h-3.5 w-3.5 text-rose-600" />
              )}
              <span>{statusText}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
          <div className="rounded-2xl border border-stone-200 bg-stone-50 p-3">
            <p className="text-[11px] text-stone-500">{t.offlineSync.pendingCount}</p>
            <p className="mt-0.5 text-lg font-bold text-stone-900" data-testid="drawer-pending-count">
              {pendingOutboxCount}
            </p>
          </div>
          <div className="rounded-2xl border border-stone-200 bg-stone-50 p-3">
            <p className="text-[11px] text-stone-500">{t.offlineSync.conflictsCount}</p>
            <p
              className={`mt-0.5 text-lg font-bold ${
                conflictCount + failedCount > 0 ? 'text-rose-700' : 'text-stone-900'
              }`}
              data-testid="drawer-conflict-count"
            >
              {conflictCount + failedCount}
            </p>
          </div>
          <div className="rounded-2xl border border-stone-200 bg-stone-50 p-3">
            <p className="text-[11px] text-stone-500">{t.offlineSync.lastSynced}</p>
            <p className="mt-1 text-xs font-semibold text-stone-800">
              {lastSyncedAt
                ? new Date(lastSyncedAt).toLocaleTimeString()
                : t.offlineSync.neverSynced}
            </p>
          </div>
        </div>

        {!isOnline && (
          <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <p className="font-semibold">{t.offlineSync.otherDeviceWarning}</p>
            <p className="mt-1 text-[11px] opacity-90">{t.offlineSync.financialBlockedOffline}</p>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void checkConnection()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
            data-testid="verify-connection-btn"
          >
            <Wifi className="h-3.5 w-3.5" />
            {t.offlineSync.checkConnection}
          </button>
          <button
            type="button"
            onClick={() => void triggerSync(true)}
            disabled={syncState === 'SYNCING'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-3.5 py-1.5 text-xs font-semibold text-amber-100 hover:bg-stone-800 disabled:opacity-50"
            data-testid="sync-now-btn"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncState === 'SYNCING' ? 'animate-spin' : ''}`} />
            {t.offlineSync.syncNow}
          </button>
        </div>

        <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto pr-1">
          {outboxItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-stone-200 py-8 text-center text-xs text-stone-500">
              <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-600" />
              <p>{t.offlineSync.emptyQueue}</p>
            </div>
          ) : (
            outboxItems.map((item) => {
              const isConflict = item.status === 'CONFLICT';
              const isFailed = item.status === 'FAILED';
              const parsedPayload = (() => {
                try {
                  return JSON.parse(item.payloadJson) as Record<string, unknown>;
                } catch {
                  return {};
                }
              })();

              return (
                <div
                  key={item.clientMutationId}
                  data-testid={`outbox-item-${item.clientMutationId}`}
                  className={`rounded-2xl border p-3.5 text-xs space-y-2 ${
                    isConflict || isFailed
                      ? 'border-rose-200 bg-rose-50/70'
                      : 'border-amber-200 bg-amber-50/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-bold text-stone-900">{item.operation}</span>
                      <p className="text-[11px] text-stone-500">
                        {item.entityType} · {new Date(item.createdAt).toLocaleTimeString()}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isConflict || isFailed
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {isConflict || isFailed ? (
                        <AlertTriangle className="h-3 w-3" />
                      ) : (
                        <Clock className="h-3 w-3" />
                      )}
                      {item.status}
                    </span>
                  </div>

                  {(item.conflictDetail?.message || item.lastError) && (
                    <p className="rounded-xl bg-white/80 px-3 py-2 text-[11px] text-rose-800">
                      {item.conflictDetail?.message || item.lastError}
                    </p>
                  )}

                  {item.conflictDetail?.authoritativeState && (
                    <p className="text-[11px] text-stone-600">
                      Server state:{' '}
                      <code className="rounded bg-stone-100 px-1 py-0.5 text-[10px]">
                        {JSON.stringify(item.conflictDetail.authoritativeState)}
                      </code>
                    </p>
                  )}

                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    {isConflict &&
                      (item.operation === 'CUSTOMER_ORDER_CREATE' ||
                        item.operation === 'WAITER_ORDER_CREATE') &&
                      onReviewOrderConflict && (
                        <button
                          type="button"
                          onClick={async () => {
                            await resolveConflict(
                              item.clientMutationId,
                              'REVIEW_AND_RESUBMIT',
                              'Customer reviewing updated menu'
                            );
                            onReviewOrderConflict(parsedPayload, item.clientMutationId);
                            onClose();
                          }}
                          className="rounded-xl bg-[#1C1917] px-3 py-1 text-[11px] font-semibold text-amber-100"
                        >
                          {t.offlineSync.reviewResubmit}
                        </button>
                      )}

                    {isConflict && (
                      <button
                        type="button"
                        onClick={() =>
                          void resolveConflict(
                            item.clientMutationId,
                            'ACCEPT_SERVER',
                            'Accepted server authoritative state'
                          )
                        }
                        className="rounded-xl border border-stone-300 bg-white px-3 py-1 text-[11px] font-semibold text-stone-700"
                      >
                        {t.offlineSync.acceptServer}
                      </button>
                    )}

                    {isFailed && (
                      <button
                        type="button"
                        onClick={() => void triggerSync(true)}
                        className="rounded-xl border border-stone-300 bg-white px-3 py-1 text-[11px] font-semibold text-stone-700"
                      >
                        {t.offlineSync.retryAction}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void discardQueuedItem(item.clientMutationId)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      {t.offlineSync.discardAction}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
