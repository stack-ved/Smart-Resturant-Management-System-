import React, { useState } from 'react';
import { Delete, KeyRound, ShieldCheck } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';

interface StaffLoginCardProps {
  portal: 'ADMIN' | 'KITCHEN' | 'WAITER';
  title: string;
  subtitle: string;
}

export function StaffLoginCard({ portal, title, subtitle }: StaffLoginCardProps) {
  const { t } = useI18n();
  const { login } = useAuth();
  const [username, setUsername] = useState('');
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function appendDigit(digit: string) {
    if (pin.length < 8) {
      setPin((p) => p + digit);
    }
  }

  function backspace() {
    setPin((p) => p.slice(0, -1));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!username.trim()) {
      setError('Username is required');
      return;
    }
    if (!/^\d{4,8}$/.test(pin)) {
      setError(t.enterPin);
      return;
    }

    setSubmitting(true);
    try {
      await login({ username: username.trim(), pin, portal });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to reach server');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto mt-8 w-full max-w-md rounded-3xl border border-stone-200/90 bg-white p-6 shadow-xl shadow-stone-900/5 sm:p-8">
      <div className="mb-6 flex items-center gap-3">
        <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-amber-100 text-amber-800">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <div>
          <h1 className="font-display text-2xl font-bold text-stone-900">{title}</h1>
          <p className="text-xs text-stone-500">{subtitle}</p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-stone-600">
            {t.username}
          </label>
          <input
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. owner"
            className="w-full rounded-xl border border-stone-300 bg-stone-50/70 px-3.5 py-2.5 text-sm text-stone-900 outline-none transition focus:border-amber-600 focus:bg-white focus:ring-2 focus:ring-amber-500/20"
            data-testid="login-username"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-stone-600">
            {t.pin}
          </label>
          <div className="relative">
            <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" />
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder={t.enterPin}
              className="w-full rounded-xl border border-stone-300 bg-stone-50/70 py-2.5 pl-10 pr-4 text-center text-lg font-semibold tracking-[0.4em] text-stone-900 outline-none transition focus:border-amber-600 focus:bg-white focus:ring-2 focus:ring-amber-500/20"
              data-testid="login-pin"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-1">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => appendDigit(d)}
              className="rounded-xl border border-stone-200 bg-stone-50 py-2.5 text-base font-semibold text-stone-800 transition hover:bg-amber-50 hover:border-amber-300 active:scale-95"
            >
              {d}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setPin('')}
            className="rounded-xl border border-stone-200 bg-stone-50 py-2.5 text-xs font-semibold text-stone-500 transition hover:bg-stone-100"
          >
            CLR
          </button>
          <button
            type="button"
            onClick={() => appendDigit('0')}
            className="rounded-xl border border-stone-200 bg-stone-50 py-2.5 text-base font-semibold text-stone-800 transition hover:bg-amber-50 hover:border-amber-300 active:scale-95"
          >
            0
          </button>
          <button
            type="button"
            onClick={backspace}
            className="flex items-center justify-center rounded-xl border border-stone-200 bg-stone-50 py-2.5 text-stone-600 transition hover:bg-stone-100"
            aria-label="Backspace"
          >
            <Delete className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            data-testid="login-error"
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-xl bg-[#1C1917] px-4 py-3 text-sm font-semibold text-amber-100 shadow-sm transition hover:bg-stone-800 disabled:opacity-50"
          data-testid="login-submit"
        >
          {submitting ? '...' : t.login}
        </button>
      </form>
    </div>
  );
}
