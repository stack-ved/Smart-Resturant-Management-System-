import { useCallback, useEffect, useState } from 'react';
import { io as createSocket } from 'socket.io-client';
import type { AdminFeedbackDashboardSummary, MenuItem } from '@rms/shared';
import { Eye, EyeOff, MessageSquare, RefreshCw, Star } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';

export function AdminFeedbackSection() {
  const { t } = useI18n();
  const [summary, setSummary] = useState<AdminFeedbackDashboardSummary | null>(null);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [ratingFilter, setRatingFilter] = useState('');
  const [menuItemFilter, setMenuItemFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('fromDate', fromDate);
      if (toDate) qs.set('toDate', toDate);
      if (ratingFilter) qs.set('rating', ratingFilter);
      if (menuItemFilter) qs.set('menuItemId', menuItemFilter);
      if (statusFilter) qs.set('status', statusFilter);

      const [fb, mn] = await Promise.all([
        apiRequest<AdminFeedbackDashboardSummary>(`/api/admin/feedback?${qs.toString()}`),
        apiRequest<{ items: MenuItem[] }>('/api/admin/menu/items').catch(() => ({
          items: [] as MenuItem[],
        })),
      ]);
      setSummary(fb);
      setMenuItems(mn.items ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load customer feedback');
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, ratingFilter, menuItemFilter, statusFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const socket = createSocket({ withCredentials: true });
    socket.on('feedback:submitted', () => loadData());
    return () => {
      socket.disconnect();
    };
  }, [loadData]);

  async function toggleStatus(reviewId: string, nextStatus: 'PUBLISHED' | 'HIDDEN') {
    setError(null);
    try {
      await apiRequest(`/api/admin/feedback/${reviewId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update review status');
    }
  }

  const metricCards = summary
    ? [
        { label: 'Average Overall', value: summary.averageOverall !== null ? `${summary.averageOverall} / 5` : '—' },
        { label: 'Total Reviews', value: String(summary.totalReviews) },
        { label: t.feedback.taste, value: summary.averageTaste !== null ? `${summary.averageTaste} / 5` : '—' },
        { label: t.feedback.quality, value: summary.averageQuality !== null ? `${summary.averageQuality} / 5` : '—' },
        { label: t.feedback.presentation, value: summary.averagePresentation !== null ? `${summary.averagePresentation} / 5` : '—' },
        { label: t.feedback.service, value: summary.averageService !== null ? `${summary.averageService} / 5` : '—' },
        { label: t.feedback.ambience, value: summary.averageAmbience !== null ? `${summary.averageAmbience} / 5` : '—' },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.reviews}</h2>
          <p className="text-xs text-stone-500">
            Verified post-service customer ratings across overall experience and individual dishes.
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          className="inline-flex items-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700">
          {error}
        </div>
      )}

      {/* Filters */}
      <div className="grid gap-2 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs sm:grid-cols-5 text-xs">
        <input
          type="date"
          value={fromDate}
          onChange={(e) => setFromDate(e.target.value)}
          className="rounded-xl border border-stone-300 px-3 py-2"
        />
        <input
          type="date"
          value={toDate}
          onChange={(e) => setToDate(e.target.value)}
          className="rounded-xl border border-stone-300 px-3 py-2"
        />
        <select
          value={ratingFilter}
          onChange={(e) => setRatingFilter(e.target.value)}
          className="rounded-xl border border-stone-300 px-3 py-2"
        >
          <option value="">All Ratings</option>
          <option value="5">5 Stars</option>
          <option value="4">4 Stars</option>
          <option value="3">3 Stars</option>
          <option value="2">2 Stars</option>
          <option value="1">1 Star</option>
        </select>
        <select
          value={menuItemFilter}
          onChange={(e) => setMenuItemFilter(e.target.value)}
          className="rounded-xl border border-stone-300 px-3 py-2"
        >
          <option value="">All Food Items</option>
          {menuItems.map((it) => (
            <option key={it.id} value={it.id}>
              {it.nameEn}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-xl border border-stone-300 px-3 py-2"
        >
          <option value="">All Statuses</option>
          <option value="PUBLISHED">PUBLISHED</option>
          <option value="HIDDEN">HIDDEN</option>
        </select>
      </div>

      {loading || !summary ? (
        <div className="h-32 animate-pulse rounded-2xl border border-stone-200 bg-white" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {metricCards.map((c) => (
              <div key={c.label} className="rounded-2xl border border-stone-200 bg-white p-4 shadow-xs">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  {c.label}
                </p>
                <p className="mt-1.5 flex items-center gap-1.5 text-xl font-bold text-stone-900">
                  <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
                  {c.value}
                </p>
              </div>
            ))}
          </div>

          {summary.itemSummaries.length > 0 && (
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs">
              <h3 className="mb-3 text-sm font-bold text-stone-900">Food-Item Rating Summaries</h3>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 text-xs">
                {summary.itemSummaries.map((item) => (
                  <div
                    key={item.menuItemId}
                    className="flex items-center justify-between rounded-xl border border-stone-100 bg-stone-50 px-3.5 py-2.5"
                  >
                    <div>
                      <p className="font-bold text-stone-900">{item.itemNameEn}</p>
                      <p className="text-[11px] text-stone-500">{item.reviewCount} ratings</p>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 font-bold text-amber-900">
                      <Star className="h-3 w-3 fill-amber-500 text-amber-600" />
                      {item.averageRating}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {summary.reviews.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-500">
              <MessageSquare className="mx-auto mb-2 h-8 w-8 text-stone-300" />
              No customer reviews submitted yet for the selected filters.
            </div>
          ) : (
            <div className="space-y-3">
              {summary.reviews.map((rev) => (
                <div
                  key={rev.id}
                  data-testid={`admin-review-${rev.orderNumber}`}
                  className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-stone-900">{rev.customerName}</span>
                        <span className="text-xs font-semibold text-amber-800">
                          {rev.orderNumber} · Table {rev.tableNumber}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            rev.status === 'PUBLISHED'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-stone-100 text-stone-600'
                          }`}
                        >
                          {rev.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-stone-400">
                        {new Date(rev.createdAt).toLocaleString()}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-900">
                        <Star className="h-3.5 w-3.5 fill-amber-500 text-amber-600" />
                        {rev.overallRating} / 5
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          toggleStatus(rev.id, rev.status === 'PUBLISHED' ? 'HIDDEN' : 'PUBLISHED')
                        }
                        className="inline-flex items-center gap-1 rounded-xl border border-stone-200 px-2.5 py-1.5 text-[11px] font-semibold text-stone-600 hover:bg-stone-50"
                      >
                        {rev.status === 'PUBLISHED' ? (
                          <>
                            <EyeOff className="h-3.5 w-3.5" /> Hide
                          </>
                        ) : (
                          <>
                            <Eye className="h-3.5 w-3.5" /> Publish
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 text-[11px] text-stone-600">
                    <span className="rounded-lg bg-stone-50 px-2 py-1">Taste: {rev.tasteRating}/5</span>
                    <span className="rounded-lg bg-stone-50 px-2 py-1">Quality: {rev.qualityRating}/5</span>
                    <span className="rounded-lg bg-stone-50 px-2 py-1">Presentation: {rev.presentationRating}/5</span>
                    <span className="rounded-lg bg-stone-50 px-2 py-1">Service: {rev.serviceRating}/5</span>
                    <span className="rounded-lg bg-stone-50 px-2 py-1">Ambience: {rev.ambienceRating}/5</span>
                  </div>

                  {rev.comment && (
                    <p className="rounded-xl bg-stone-50 px-3.5 py-2.5 text-xs text-stone-800">
                      "{rev.comment}"
                    </p>
                  )}

                  {rev.itemRatings.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                      {rev.itemRatings.map((ir) => (
                        <span
                          key={ir.id}
                          className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-stone-700"
                        >
                          {ir.itemNameEn}: <strong>{ir.rating}★</strong>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
