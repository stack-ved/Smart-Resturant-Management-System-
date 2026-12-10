import React, { useMemo, useState } from 'react';
import type { CustomerFeedbackRecord, CustomerOrder } from '@rms/shared';
import { CheckCircle2, Star, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useI18n } from '../../context/I18nContext';

interface Props {
  order: CustomerOrder;
  sessionToken: string;
  onClose: () => void;
  onSubmitted: (review: CustomerFeedbackRecord) => void;
}

function StarRow({
  label,
  value,
  onChange,
  testIdPrefix,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  testIdPrefix: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1">
      <span className="text-xs font-semibold text-stone-700">{label}</span>
      <div className="flex items-center gap-1">
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            onClick={() => onChange(star)}
            data-testid={`${testIdPrefix}-${star}`}
            aria-label={`${label} ${star} stars`}
            className="rounded-lg p-1 transition hover:scale-105"
          >
            <Star
              className={`h-5 w-5 ${
                star <= value
                  ? 'fill-amber-400 text-amber-500'
                  : 'text-stone-300 hover:text-amber-300'
              }`}
            />
          </button>
        ))}
      </div>
    </div>
  );
}

export function CustomerFeedbackModal({ order, sessionToken, onClose, onSubmitted }: Props) {
  const { language, t } = useI18n();

  const distinctOrderItems = useMemo(() => {
    const map = new Map<string, { menuItemId: string; itemNameEn: string; itemNameNe: string }>();
    for (const it of order.items) {
      if (!map.has(it.menuItemId)) {
        map.set(it.menuItemId, {
          menuItemId: it.menuItemId,
          itemNameEn: it.itemNameEn,
          itemNameNe: it.itemNameNe,
        });
      }
    }
    return Array.from(map.values());
  }, [order.items]);

  const [overallRating, setOverallRating] = useState(5);
  const [tasteRating, setTasteRating] = useState(5);
  const [qualityRating, setQualityRating] = useState(5);
  const [presentationRating, setPresentationRating] = useState(5);
  const [serviceRating, setServiceRating] = useState(5);
  const [ambienceRating, setAmbienceRating] = useState(5);
  const [itemScores, setItemScores] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    for (const item of distinctOrderItems) init[item.menuItemId] = 5;
    return init;
  });
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedReview, setSubmittedReview] = useState<CustomerFeedbackRecord | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ review: CustomerFeedbackRecord }>('/api/public/feedback', {
        method: 'POST',
        headers: { 'X-Customer-Session': sessionToken },
        body: JSON.stringify({
          orderId: order.id,
          overallRating,
          tasteRating,
          qualityRating,
          presentationRating,
          serviceRating,
          ambienceRating,
          comment: comment.trim(),
          itemRatings: distinctOrderItems.map((it) => ({
            menuItemId: it.menuItemId,
            rating: itemScores[it.menuItemId] ?? 5,
            comment: '',
          })),
        }),
      });
      setSubmittedReview(res.review);
      onSubmitted(res.review);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to submit feedback');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      data-testid="customer-feedback-modal"
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-stone-200 bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-stone-100 pb-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
              {order.orderNumber} · Table {order.tableNumber}
            </p>
            <h2 className="font-display text-xl font-bold text-stone-900">
              {submittedReview ? t.feedback.thankYouTitle : t.feedback.inviteTitle}
            </h2>
            <p className="text-xs text-stone-500">
              {submittedReview ? t.feedback.thankYouSubtitle : t.feedback.inviteSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-xl p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {submittedReview ? (
          <div className="py-6 text-center space-y-4" data-testid="feedback-success-state">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700">
              <CheckCircle2 className="h-8 w-8" />
            </div>
            <p className="text-sm font-semibold text-stone-800">
              Overall Rating: {submittedReview.overallRating} / 5
            </p>
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-[#1C1917] px-5 py-2.5 text-xs font-semibold text-amber-100"
            >
              Done
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {error}
              </div>
            )}

            <div className="rounded-2xl border border-amber-200/80 bg-amber-50/40 p-3.5">
              <StarRow
                label={t.feedback.overall}
                value={overallRating}
                onChange={setOverallRating}
                testIdPrefix="star-overall"
              />
            </div>

            <div className="rounded-2xl border border-stone-200 bg-stone-50/60 p-3.5 space-y-1">
              <StarRow
                label={t.feedback.taste}
                value={tasteRating}
                onChange={setTasteRating}
                testIdPrefix="star-taste"
              />
              <StarRow
                label={t.feedback.quality}
                value={qualityRating}
                onChange={setQualityRating}
                testIdPrefix="star-quality"
              />
              <StarRow
                label={t.feedback.presentation}
                value={presentationRating}
                onChange={setPresentationRating}
                testIdPrefix="star-presentation"
              />
              <StarRow
                label={t.feedback.service}
                value={serviceRating}
                onChange={setServiceRating}
                testIdPrefix="star-service"
              />
              <StarRow
                label={t.feedback.ambience}
                value={ambienceRating}
                onChange={setAmbienceRating}
                testIdPrefix="star-ambience"
              />
            </div>

            {distinctOrderItems.length > 0 && (
              <div className="rounded-2xl border border-stone-200 p-3.5 space-y-1">
                <p className="mb-1 text-xs font-bold uppercase tracking-wider text-stone-600">
                  {t.feedback.rateItems}
                </p>
                {distinctOrderItems.map((it) => (
                  <StarRow
                    key={it.menuItemId}
                    label={language === 'ne' && it.itemNameNe ? it.itemNameNe : it.itemNameEn}
                    value={itemScores[it.menuItemId] ?? 5}
                    onChange={(n) =>
                      setItemScores((prev) => ({ ...prev, [it.menuItemId]: n }))
                    }
                    testIdPrefix={`star-item-${it.menuItemId}`}
                  />
                ))}
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-semibold text-stone-700">
                {t.feedback.comments}
              </label>
              <textarea
                rows={3}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder={t.feedback.commentsPlaceholder}
                data-testid="feedback-comment-input"
                className="w-full rounded-xl border border-stone-300 px-3 py-2 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-stone-700"
              >
                {t.feedback.later}
              </button>
              <button
                type="submit"
                disabled={submitting}
                data-testid="submit-feedback-btn"
                className="rounded-xl bg-[#1C1917] px-5 py-2 text-xs font-semibold text-amber-100 hover:bg-stone-800 disabled:opacity-60"
              >
                {submitting ? t.feedback.submitting : t.feedback.submit}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
