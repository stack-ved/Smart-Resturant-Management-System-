import React, { useEffect, useState } from 'react';
import {
  canMutateStaffMember,
  type Language,
  type PublicStaffProfile,
  type StaffRole,
} from '@rms/shared';
import { Edit3, KeyRound, Plus, Shield, UserCheck, UserX } from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useI18n } from '../../context/I18nContext';

export function AdminStaffSection() {
  const { session } = useAuth();
  const { t } = useI18n();
  const actor = session!.staff;

  const [staffList, setStaffList] = useState<PublicStaffProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createForm, setCreateForm] = useState({
    username: '',
    fullName: '',
    role: 'WAITER' as StaffRole,
    pin: '',
    preferredLanguage: 'en' as Language,
  });

  const [editingStaff, setEditingStaff] = useState<PublicStaffProfile | null>(null);
  const [editForm, setEditForm] = useState({
    fullName: '',
    role: 'WAITER' as StaffRole,
  });

  const [pinTarget, setPinTarget] = useState<PublicStaffProfile | null>(null);
  const [newPin, setNewPin] = useState('');

  async function loadStaff() {
    setLoading(true);
    try {
      const res = await apiRequest<{ staff: PublicStaffProfile[] }>('/api/admin/staff');
      setStaffList(res.staff);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load staff');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadStaff();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/admin/staff', {
        method: 'POST',
        body: JSON.stringify(createForm),
      });
      setCreateForm({ username: '', fullName: '', role: 'WAITER', pin: '', preferredLanguage: 'en' });
      setShowCreate(false);
      setFeedback('Staff account created');
      await loadStaff();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create staff');
    }
  }

  async function handleUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editingStaff) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/staff/${editingStaff.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editForm),
      });
      setEditingStaff(null);
      setFeedback('Staff details updated');
      await loadStaff();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update staff');
    }
  }

  async function handleToggleActive(member: PublicStaffProfile) {
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/staff/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !member.isActive }),
      });
      setFeedback(member.isActive ? 'Account disabled' : 'Account enabled');
      await loadStaff();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change account status');
    }
  }

  async function handleChangePin(e: React.FormEvent) {
    e.preventDefault();
    if (!pinTarget) return;
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/staff/${pinTarget.id}/pin`, {
        method: 'POST',
        body: JSON.stringify({ pin: newPin }),
      });
      setPinTarget(null);
      setNewPin('');
      setFeedback('PIN updated securely');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update PIN');
    }
  }

  const availableRoles: StaffRole[] =
    actor.role === 'OWNER' ? ['ADMIN', 'CHEF', 'WAITER', 'OWNER'] : ['ADMIN', 'CHEF', 'WAITER'];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-stone-900">{t.staff}</h2>
          <p className="text-xs text-stone-500">
            Manage Owner, Admin, Chef, and Waiter accounts with hashed PIN access.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100 transition hover:bg-stone-800"
          data-testid="open-create-staff-btn"
        >
          <Plus className="h-4 w-4" />
          {t.addStaff}
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-700">
          {feedback}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5 space-y-4"
          data-testid="create-staff-form"
        >
          <h3 className="text-sm font-bold text-stone-900">{t.addStaff}</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              type="text"
              required
              placeholder={t.username}
              value={createForm.username}
              onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-staff-username"
            />
            <input
              type="text"
              required
              placeholder={t.fullName}
              value={createForm.fullName}
              onChange={(e) => setCreateForm({ ...createForm, fullName: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-staff-fullname"
            />
            <select
              value={createForm.role}
              onChange={(e) => setCreateForm({ ...createForm, role: e.target.value as StaffRole })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-staff-role"
            >
              {availableRoles.map((r) => (
                <option key={r} value={r}>
                  {t.roles[r]}
                </option>
              ))}
            </select>
            <input
              type="password"
              inputMode="numeric"
              required
              minLength={4}
              maxLength={8}
              placeholder={t.enterPin}
              value={createForm.pin}
              onChange={(e) =>
                setCreateForm({ ...createForm, pin: e.target.value.replace(/\D/g, '').slice(0, 8) })
              }
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm"
              data-testid="create-staff-pin"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-600"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
              data-testid="create-staff-submit"
            >
              {t.create}
            </button>
          </div>
        </form>
      )}

      {editingStaff && (
        <form
          onSubmit={handleUpdate}
          className="rounded-2xl border border-stone-300 bg-white p-5 shadow-sm space-y-3"
        >
          <h3 className="text-sm font-bold text-stone-900">
            Edit Staff: @{editingStaff.username}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={editForm.fullName}
              onChange={(e) => setEditForm({ ...editForm, fullName: e.target.value })}
              className="rounded-xl border border-stone-300 px-3 py-2 text-sm"
            />
            <select
              value={editForm.role}
              disabled={editingStaff.isPrimaryOwner}
              onChange={(e) => setEditForm({ ...editForm, role: e.target.value as StaffRole })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm disabled:bg-stone-100"
            >
              {availableRoles.map((r) => (
                <option key={r} value={r}>
                  {t.roles[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingStaff(null)}
              className="rounded-xl border border-stone-300 px-3 py-1.5 text-xs font-semibold text-stone-600"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              className="rounded-xl bg-[#1C1917] px-4 py-1.5 text-xs font-semibold text-amber-100"
            >
              {t.saveChanges}
            </button>
          </div>
        </form>
      )}

      {pinTarget && (
        <form
          onSubmit={handleChangePin}
          className="rounded-2xl border border-amber-300 bg-amber-50/60 p-5 space-y-3"
        >
          <h3 className="text-sm font-bold text-stone-900">
            {t.changePin}: {pinTarget.fullName} (@{pinTarget.username})
          </h3>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="password"
              inputMode="numeric"
              required
              minLength={4}
              maxLength={8}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
              placeholder={t.enterPin}
              className="rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-sm"
              data-testid="change-pin-input"
            />
            <button
              type="submit"
              className="rounded-xl bg-[#1C1917] px-4 py-2 text-xs font-semibold text-amber-100"
            >
              {t.confirm}
            </button>
            <button
              type="button"
              onClick={() => setPinTarget(null)}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-600"
            >
              {t.cancel}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-6 text-sm text-stone-500">Loading staff...</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {staffList.map((member) => {
            const mutable = canMutateStaffMember(actor, member).allowed;
            return (
              <div
                key={member.id}
                className="flex flex-col justify-between rounded-2xl border border-stone-200 bg-white p-4 shadow-xs"
                data-testid={`staff-card-${member.username}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-stone-900">{member.fullName}</p>
                      <p className="text-xs text-stone-500">@{member.username}</p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        member.isActive
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-rose-50 text-rose-700'
                      }`}
                    >
                      {member.isActive ? t.active : t.disabled}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <span className="rounded-lg bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-700">
                      {t.roles[member.role]}
                    </span>
                    {member.isPrimaryOwner && (
                      <span className="inline-flex items-center gap-1 rounded-lg bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                        <Shield className="h-3 w-3" />
                        {t.primaryOwner}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2 border-t border-stone-100 pt-3">
                  {mutable ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingStaff(member);
                          setEditForm({ fullName: member.fullName, role: member.role });
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                      >
                        <Edit3 className="h-3 w-3" />
                        {t.edit}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPinTarget(member);
                          setNewPin('');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
                      >
                        <KeyRound className="h-3 w-3" />
                        PIN
                      </button>
                      {!member.isPrimaryOwner && actor.id !== member.id && (
                        <button
                          type="button"
                          onClick={() => handleToggleActive(member)}
                          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                            member.isActive
                              ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                              : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          {member.isActive ? (
                            <>
                              <UserX className="h-3 w-3" />
                              {t.disableAccount}
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3 w-3" />
                              {t.enableAccount}
                            </>
                          )}
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="text-[11px] text-stone-400">Protected account</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
