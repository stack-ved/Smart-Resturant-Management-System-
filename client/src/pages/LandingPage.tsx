import { Link } from 'react-router-dom';
import { CalendarCheck, ChefHat, QrCode, ShieldCheck, UserCheck } from 'lucide-react';
import { TopBar } from '../components/TopBar';
import { useI18n } from '../context/I18nContext';
import { useAuth } from '../context/AuthContext';

export function LandingPage() {
  const { t } = useI18n();
  const { restaurant } = useAuth();

  return (
    <div className="min-h-screen bg-[#FAF7F2]">
      <TopBar />

      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-16">
        <section className="rounded-3xl border border-stone-200/80 bg-white p-6 shadow-xl shadow-stone-900/5 sm:p-10">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-center lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <span className="inline-flex items-center gap-2 rounded-full border border-amber-300/70 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-900">
                <QrCode className="h-3.5 w-3.5" />
                Single-Restaurant Dine-In Platform
              </span>
              <h1 className="font-display text-4xl font-bold tracking-tight text-stone-900 sm:text-5xl">
                {restaurant?.restaurantName || t.appName}
              </h1>
              <p className="text-sm leading-relaxed text-stone-600 sm:text-base">
                {t.scanQrHint}
              </p>
            </div>

            <Link
              to="/reserve"
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-2xl bg-[#1C1917] px-6 py-3.5 text-sm font-semibold text-amber-100 shadow-md transition hover:bg-stone-800"
            >
              <CalendarCheck className="h-4 w-4 text-amber-300" />
              {t.customerReservation}
            </Link>
          </div>
        </section>

        <section className="mt-10">
          <h2 className="mb-4 text-xs font-semibold uppercase tracking-widest text-stone-500">
            {t.selectRolePortal}
          </h2>
          <div className="grid gap-4 sm:grid-cols-3">
            <Link
              to="/admin"
              className="group rounded-2xl border border-stone-200 bg-white p-6 shadow-xs transition hover:-translate-y-0.5 hover:border-amber-400 hover:shadow-md"
            >
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-amber-100 text-amber-800">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <h3 className="font-display text-2xl font-bold text-stone-900">
                {t.ownerAdminPortal}
              </h3>
              <p className="mt-1 text-xs text-stone-500">
                Menu, tables &amp; QR, staff PINs, payments, reports &amp; settings
              </p>
            </Link>

            <Link
              to="/kitchen"
              className="group rounded-2xl border border-stone-200 bg-white p-6 shadow-xs transition hover:-translate-y-0.5 hover:border-amber-400 hover:shadow-md"
            >
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-stone-900 text-amber-300">
                <ChefHat className="h-5 w-5" />
              </div>
              <h3 className="font-display text-2xl font-bold text-stone-900">
                {t.kitchenPortal}
              </h3>
              <p className="mt-1 text-xs text-stone-500">
                Live 5-stage Kanban board, shared kitchen terminal &amp; chef assignment
              </p>
            </Link>

            <Link
              to="/waiter"
              className="group rounded-2xl border border-stone-200 bg-white p-6 shadow-xs transition hover:-translate-y-0.5 hover:border-amber-400 hover:shadow-md"
            >
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800">
                <UserCheck className="h-5 w-5" />
              </div>
              <h3 className="font-display text-2xl font-bold text-stone-900">
                {t.waiterPortal}
              </h3>
              <p className="mt-1 text-xs text-stone-500">
                Mobile-first serving, floor tables, customer orders &amp; checkout
              </p>
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
