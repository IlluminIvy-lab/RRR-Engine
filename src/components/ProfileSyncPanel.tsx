import React, { useEffect, useState } from 'react';
import { CloudUpload, KeyRound, Lock, Unlock, RefreshCw, AlertCircle, CheckCircle2, LogOut, LifeBuoy } from 'lucide-react';
import {
  AppExportData,
  CloudProfile,
  DecisionHistoryEntry,
  FullApplicationPackage,
  IntakeProfileData,
  NeedStatus,
  NeedUrgency,
  ProfileNeedKey,
  TrackerItem,
  TranslationResult,
} from '../types';

// Cross-device profile service (Cloudflare Worker + D1). The endpoint is
// public by design — the access code + PIN are the credential, never this
// URL. See workers/profiles-api/worker.js.
const PROFILE_API = 'https://rrr-profiles-api.shawantonio.workers.dev';

const LS_CODE_KEY = 'rrr_profile_access_code';
const SS_TOKEN_KEY = 'rrr_profile_token';

const NEED_OPTIONS: { key: ProfileNeedKey; label: string }[] = [
  { key: 'sleep', label: 'A place to sleep' },
  { key: 'food', label: 'Food' },
  { key: 'transport', label: 'Getting to places' },
  { key: 'work', label: 'Work' },
  { key: 'paperwork', label: 'Paperwork or ID' },
  { key: 'money', label: 'Money or banking' },
  { key: 'other', label: 'Something else' },
];

interface ProfileSyncPanelProps {
  currentTranslation: TranslationResult | null;
  applicationPackages: FullApplicationPackage[];
  trackerItems: TrackerItem[];
  decisionHistory: DecisionHistoryEntry[];
  intake?: IntakeProfileData | null;
  onLoadProfileWork: (data: AppExportData) => void;
  onLoadIntake?: (intake: IntakeProfileData) => void;
  showToast: (msg: string) => void;
}

interface LoadedProfileState {
  displayName: string;
  needs: { need: ProfileNeedKey; urgency: NeedUrgency; status: NeedStatus }[];
  answers: { need: ProfileNeedKey; answeredAt: string }[];
  work: AppExportData | null;
  intake: IntakeProfileData | null;
  updatedAt: string | null;
}

const emptyLoaded = (): LoadedProfileState => ({
  displayName: '',
  needs: [],
  answers: [],
  work: null,
  intake: null,
  updatedAt: null,
});

export const ProfileSyncPanel: React.FC<ProfileSyncPanelProps> = ({
  currentTranslation,
  applicationPackages,
  trackerItems,
  decisionHistory,
  intake,
  onLoadProfileWork,
  onLoadIntake,
  showToast,
}) => {
  const [accessCode, setAccessCode] = useState<string | null>(() => {
    try { return localStorage.getItem(LS_CODE_KEY); } catch { return null; }
  });
  const [token, setToken] = useState<string | null>(() => {
    try { return sessionStorage.getItem(SS_TOKEN_KEY); } catch { return null; }
  });
  const [loaded, setLoaded] = useState<LoadedProfileState>(emptyLoaded());
  const [unlockPin, setUnlockPin] = useState('');
  const [createPin, setCreatePin] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [unlockCode, setUnlockCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justCreated, setJustCreated] = useState<{ accessCode: string; recoveryCode: string | null } | null>(null);
  const [showUnlockForm, setShowUnlockForm] = useState(false);
  const [showRecoverForm, setShowRecoverForm] = useState(false);
  const [recoverCodeInput, setRecoverCodeInput] = useState('');
  const [mustResetPin, setMustResetPin] = useState(false);
  const [recoveredCodes, setRecoveredCodes] = useState<{ accessCode: string; recoveryCode: string } | null>(null);
  const [newPin, setNewPin] = useState('');
  const [newPinConfirm, setNewPinConfirm] = useState('');

  const unlocked = !!token;

  const storeSession = (code: string, tok: string) => {
    setAccessCode(code);
    setToken(tok);
    try {
      localStorage.setItem(LS_CODE_KEY, code);
      sessionStorage.setItem(SS_TOKEN_KEY, tok);
    } catch {}
  };

  const clearSession = () => {
    setToken(null);
    try { sessionStorage.removeItem(SS_TOKEN_KEY); } catch {}
  };

  const forgetProfile = () => {
    clearSession();
    setAccessCode(null);
    setLoaded(emptyLoaded());
    setJustCreated(null);
    setMustResetPin(false);
    setRecoveredCodes(null);
    try { localStorage.removeItem(LS_CODE_KEY); } catch {}
  };

  const applyProfile = (profile: Partial<CloudProfile>, updatedAt: string | null) => {
    const resolvedIntake = profile.intake || profile.work?.intake || null;
    setLoaded({
      displayName: profile.displayName || '',
      needs: (profile.needs || []).map((n) => ({ need: n.need, urgency: n.urgency, status: n.status })),
      answers: profile.assessmentAnswers || [],
      work: profile.work || null,
      intake: resolvedIntake,
      updatedAt,
    });
  };

  const fetchProfile = async (tok: string, restoreOnLoad = false) => {
    const resp = await fetch(`${PROFILE_API}/profiles/me`, {
      headers: { Authorization: `Bearer ${tok}` },
    });
    if (resp.status === 401) {
      clearSession();
      setError('Your unlock session ended. Unlock your profile again to keep going.');
      return;
    }
    if (!resp.ok) throw new Error('Could not load your profile. Please try again.');
    const data = await resp.json();
    if (data.mustResetPin) setMustResetPin(true);
    const prof = (data.profile || {}) as Partial<CloudProfile>;
    applyProfile(prof, data.updatedAt || null);
    if (restoreOnLoad) {
      if (prof.work) onLoadProfileWork(prof.work);
      const resolvedIntake = prof.intake || prof.work?.intake || null;
      if (resolvedIntake && onLoadIntake) onLoadIntake(resolvedIntake);
    }
  };

  // On open, if a session token survives, refresh the profile from the server.
  useEffect(() => {
    if (token) {
      fetchProfile(token).catch((e) => setError(e.message || 'Could not load your profile.'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!/^\d{4,6}$/.test(createPin)) {
      setError('Choose a PIN of 4 to 6 digits. Six digits is stronger.');
      return;
    }
    if (createPin !== pinConfirm) {
      setError('The two PINs do not match.');
      return;
    }
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const intakeNeeds = (intake?.extracted?.needs || []).map((n) => ({
        need: n.need,
        urgency: n.urgency,
        status: n.status,
        updatedAt: now,
      }));
      const intakeAnswers = intakeNeeds.map((n) => ({ need: n.need, answeredAt: now }));
      const starter: Partial<CloudProfile> = {
        version: 1,
        displayName: loaded.displayName || intake?.extracted?.displayName || '',
        assessmentAnswers: intakeAnswers,
        needs: intakeNeeds,
        work: {
          version: '1.0',
          exportedAt: now,
          lastTranslation: currentTranslation,
          applicationPackages,
          trackerItems,
          decisionHistory,
          ...(intake ? { intake } : {}),
        },
        ...(intake ? { intake } : {}),
        updatedAt: now,
      };
      const resp = await fetch(`${PROFILE_API}/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: createPin, profile: starter }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || 'Could not create your profile.');
      storeSession(data.accessCode, data.token);
      setJustCreated({ accessCode: data.accessCode, recoveryCode: data.recoveryCode || null });
      setCreatePin('');
      setPinConfirm('');
      await fetchProfile(data.token);
      showToast('Profile created — it now follows you to any device');
    } catch (err: any) {
      setError(err.message || 'Could not create your profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const code = (unlockCode || accessCode || '').trim();
    if (!code) {
      setError('Enter your access code.');
      return;
    }
    if (!/^\d{4,6}$/.test(unlockPin)) {
      setError('Enter your PIN (4 to 6 digits).');
      return;
    }
    setBusy(true);
    try {
      const resp = await fetch(`${PROFILE_API}/profiles/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accessCode: code, pin: unlockPin }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || 'Access code or PIN not recognized.');
      storeSession(data.accessCode, data.token);
      setUnlockPin('');
      setUnlockCode('');
      setShowUnlockForm(false);
      await fetchProfile(data.token, true);
      showToast('Profile unlocked on this device');
    } catch (err: any) {
      setError(err.message || 'Access code or PIN not recognized.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!recoverCodeInput.trim()) {
      setError('Enter your recovery code.');
      return;
    }
    setBusy(true);
    try {
      const resp = await fetch(`${PROFILE_API}/profiles/recover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recoveryCode: recoverCodeInput }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || 'Recovery code not recognized.');
      storeSession(data.accessCode, data.token);
      setRecoverCodeInput('');
      setShowRecoverForm(false);
      setMustResetPin(true);
      setRecoveredCodes({ accessCode: data.accessCode, recoveryCode: data.recoveryCode });
      await fetchProfile(data.token, true);
      showToast('Recovery worked — now set a new PIN');
    } catch (err: any) {
      setError(err.message || 'Recovery code not recognized.');
    } finally {
      setBusy(false);
    }
  };

  const handleSetNewPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!token) return;
    if (!/^\d{4,6}$/.test(newPin)) {
      setError('Choose a PIN of 4 to 6 digits. Six digits is stronger.');
      return;
    }
    if (newPin !== newPinConfirm) {
      setError('The two PINs do not match.');
      return;
    }
    setBusy(true);
    try {
      const resp = await fetch(`${PROFILE_API}/profiles/me/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin: newPin }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        clearSession();
        setError('Your unlock session ended. Use your new recovery code to get back in.');
        return;
      }
      if (!resp.ok) throw new Error(data.error || 'Could not set your new PIN.');
      setMustResetPin(false);
      setNewPin('');
      setNewPinConfirm('');
      showToast('New PIN set — your profile is fully open again');
    } catch (err: any) {
      setError(err.message || 'Could not set your new PIN.');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async () => {
    if (!token) return;
    if (mustResetPin) {
      setError('Set a new PIN first, then you can save.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const effectiveIntake = intake || loaded.intake || undefined;
      const mergedNeeds =
        loaded.needs.length > 0
          ? loaded.needs.map((n) => ({ ...n, updatedAt: now }))
          : (effectiveIntake?.extracted?.needs || []).map((n) => ({
              need: n.need,
              urgency: n.urgency,
              status: n.status,
              updatedAt: now,
            }));
      const answers = mergedNeeds.map((n) => {
        const prior = loaded.answers.find((a) => a.need === n.need);
        return { need: n.need, answeredAt: prior ? prior.answeredAt : now };
      });
      const profile: CloudProfile = {
        version: 1,
        displayName: loaded.displayName.trim() || effectiveIntake?.extracted?.displayName || '',
        assessmentAnswers: answers,
        needs: mergedNeeds,
        work: {
          version: '1.0',
          exportedAt: now,
          lastTranslation: currentTranslation,
          applicationPackages,
          trackerItems,
          decisionHistory,
          ...(effectiveIntake ? { intake: effectiveIntake } : {}),
        },
        ...(effectiveIntake ? { intake: effectiveIntake } : {}),
        updatedAt: now,
      };
      const resp = await fetch(`${PROFILE_API}/profiles/me`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ profile }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        clearSession();
        setError('Your unlock session ended. Unlock your profile again, then save.');
        return;
      }
      if (resp.status === 403 && data.mustResetPin) {
        setMustResetPin(true);
        setError('Set a new PIN first, then you can save.');
        return;
      }
      if (!resp.ok) throw new Error(data.error || 'Could not save your profile.');
      setLoaded((prev) => ({
        ...prev,
        answers,
        intake: effectiveIntake || prev.intake,
        updatedAt: data.updatedAt || now,
      }));
      showToast('Profile saved — it will be there on any device');
    } catch (err: any) {
      setError(err.message || 'Could not save your profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadWork = () => {
    if (!loaded.work && !loaded.intake) {
      setError('This profile has no saved work in it yet. Save from the device that has your work first.');
      return;
    }
    if (loaded.work) onLoadProfileWork(loaded.work);
    const resolvedIntake = loaded.intake || loaded.work?.intake || null;
    if (resolvedIntake && onLoadIntake) onLoadIntake(resolvedIntake);
    showToast('Profile work loaded onto this device');
  };

  const handleLock = async () => {
    if (token) {
      try {
        await fetch(`${PROFILE_API}/profiles/me/session`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {}
    }
    clearSession();
    setLoaded(emptyLoaded());
    setMustResetPin(false);
    setRecoveredCodes(null);
    showToast('Profile locked on this device');
  };

  const toggleNeed = (need: ProfileNeedKey) => {
    setLoaded((prev) => {
      const exists = prev.needs.find((n) => n.need === need);
      return {
        ...prev,
        needs: exists
          ? prev.needs.filter((n) => n.need !== need)
          : [...prev.needs, { need, urgency: 'soon' as NeedUrgency, status: 'open' as NeedStatus }],
      };
    });
  };

  const updateNeed = (need: ProfileNeedKey, patch: Partial<{ urgency: NeedUrgency; status: NeedStatus }>) => {
    setLoaded((prev) => ({
      ...prev,
      needs: prev.needs.map((n) => (n.need === need ? { ...n, ...patch } : n)),
    }));
  };

  const inputCls = 'bg-black/80 border border-[#2B2B2B] rounded-lg px-3 py-2 text-sm text-[#F4EDE1] focus:outline-none focus:ring-1 focus:ring-[#C99A44] w-full';
  const labelCls = 'block text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider mb-1';

  return (
    <div className="p-4 rounded-xl bg-[#2F4A3E]/20 border border-[#2F4A3E] space-y-3">
      <div className="flex items-center gap-2">
        <CloudUpload className="w-4 h-4 text-[#C99A44]" />
        <h4 className="text-sm font-bold text-[#F4EDE1] font-serif">Saved profile — works on any device</h4>
      </div>
      <p className="text-xs text-[#F4EDE1]/80 leading-relaxed">
        A profile is saved on the RealReentryRegister server, not just this phone. Open it on any phone or computer with your
        access code and PIN, and your answers, needs, and work are there.
      </p>

      {error && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-rose-950/40 border border-rose-800/50 text-xs text-rose-200">
          <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {justCreated && (
        <div className="p-3.5 rounded-xl bg-[#C99A44]/10 border border-[#C99A44]/60 space-y-2">
          <div className="flex items-center gap-2 text-[#C99A44] font-mono font-bold text-xs uppercase tracking-wider">
            <KeyRound className="w-4 h-4" />
            <span>Your codes — write them down now</span>
          </div>
          <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">Access code</p>
          <div className="text-2xl font-mono font-bold tracking-[0.2em] text-[#F4EDE1] text-center py-1">
            {justCreated.accessCode}
          </div>
          {justCreated.recoveryCode && (
            <>
              <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">Recovery code</p>
              <div className="text-xl font-mono font-bold tracking-[0.15em] text-[#F4EDE1] text-center py-1">
                {justCreated.recoveryCode}
              </div>
            </>
          )}
          <p className="text-xs text-[#F4EDE1] leading-relaxed">
            The access code plus your PIN opens your profile — on this phone or any other. If you lose the
            access code or forget your PIN, the recovery code is the only way back in: it opens your profile
            once, makes you set a new PIN, and is then replaced by a new recovery code. If the recovery code
            is also lost, the profile cannot be opened. Keep both codes somewhere safe, separate from your phone.
          </p>
          <button
            type="button"
            onClick={() => setJustCreated(null)}
            className="px-3 py-1.5 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors"
          >
            I wrote them down
          </button>
        </div>
      )}

      {!unlocked && !justCreated && (
        <div className="space-y-3">
          {accessCode && !showUnlockForm && !showRecoverForm ? (
            <form onSubmit={handleUnlock} className="space-y-2">
              <p className="text-xs text-[#F4EDE1]/80">
                Your profile on this device: <span className="font-mono font-bold text-[#F4EDE1]">{accessCode}</span>
              </p>
              <div>
                <label className={labelCls} htmlFor="profile-pin-unlock">Your PIN</label>
                <input
                  id="profile-pin-unlock"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={unlockPin}
                  onChange={(e) => setUnlockPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="4 to 6 digits"
                  className={inputCls}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors disabled:opacity-50"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>{busy ? 'Unlocking…' : 'Unlock my profile'}</span>
                </button>
                <button
                  type="button"
                  onClick={forgetProfile}
                  className="text-[11px] text-[#F4EDE1]/60 underline decoration-[#F4EDE1]/30 underline-offset-4 hover:text-[#F4EDE1]"
                >
                  This is not my profile
                </button>
              </div>
            </form>
          ) : !showRecoverForm ? (
            <>
              <form onSubmit={handleUnlock} className="space-y-2">
                <div>
                  <label className={labelCls} htmlFor="profile-code-unlock">Access code</label>
                  <input
                    id="profile-code-unlock"
                    type="text"
                    autoComplete="off"
                    value={unlockCode}
                    onChange={(e) => setUnlockCode(e.target.value.toUpperCase())}
                    placeholder="XXXX-XXXX-XXXX"
                    className={`${inputCls} font-mono tracking-widest`}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="profile-pin-unlock2">Your PIN</label>
                  <input
                    id="profile-pin-unlock2"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={unlockPin}
                    onChange={(e) => setUnlockPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="4 to 6 digits"
                    className={inputCls}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors disabled:opacity-50"
                >
                  <Unlock className="w-3.5 h-3.5" />
                  <span>{busy ? 'Unlocking…' : 'I have a profile — unlock it'}</span>
                </button>
              </form>

              <div className="pt-2 border-t border-[#2F4A3E]/60">
                <form onSubmit={handleCreate} className="space-y-2">
                  <p className="text-xs font-semibold text-[#F4EDE1]">New here? Create a profile:</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className={labelCls} htmlFor="profile-pin-new">Choose a PIN</label>
                      <input
                        id="profile-pin-new"
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        value={createPin}
                        onChange={(e) => setCreatePin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="6 digits is stronger"
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className={labelCls} htmlFor="profile-pin-confirm">Type it again</label>
                      <input
                        id="profile-pin-confirm"
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        value={pinConfirm}
                        onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Same PIN"
                        className={inputCls}
                      />
                    </div>
                  </div>
                  <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed">
                    You will get an access code and a recovery code. The access code plus this PIN opens your
                    profile on any device. If you lose the access code or forget the PIN, the recovery code is
                    the only way back in — and if it is lost too, the profile cannot be opened.
                  </p>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#2F4A3E] hover:bg-[#3a5c4e] text-[#F4EDE1] font-bold text-xs border border-[#C99A44]/40 transition-colors disabled:opacity-50"
                  >
                    <Lock className="w-3.5 h-3.5 text-[#C99A44]" />
                    <span>{busy ? 'Creating…' : 'Create my profile'}</span>
                  </button>
                </form>
              </div>
            </>
          ) : null}

          {!showRecoverForm ? (
            <button
              type="button"
              onClick={() => { setShowRecoverForm(true); setError(null); }}
              className="inline-flex items-center gap-1.5 text-[11px] text-[#F4EDE1]/70 underline decoration-[#F4EDE1]/30 underline-offset-4 hover:text-[#F4EDE1]"
            >
              <LifeBuoy className="w-3.5 h-3.5" />
              <span>Forgot your code or PIN? Use your recovery code</span>
            </button>
          ) : (
            <form onSubmit={handleRecover} className="space-y-2 pt-2 border-t border-[#2F4A3E]/60">
              <p className="text-xs font-semibold text-[#F4EDE1]">Get back in with your recovery code:</p>
              <div>
                <label className={labelCls} htmlFor="profile-recovery-code">Recovery code</label>
                <input
                  id="profile-recovery-code"
                  type="text"
                  autoComplete="off"
                  value={recoverCodeInput}
                  onChange={(e) => setRecoverCodeInput(e.target.value.toUpperCase())}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  className={`${inputCls} font-mono tracking-widest`}
                />
              </div>
              <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed">
                The recovery code works once. It opens your profile, makes you set a new PIN, and is then
                replaced by a new recovery code.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors disabled:opacity-50"
                >
                  <LifeBuoy className="w-3.5 h-3.5" />
                  <span>{busy ? 'Checking…' : 'Recover my profile'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => { setShowRecoverForm(false); setError(null); }}
                  className="text-[11px] text-[#F4EDE1]/60 underline decoration-[#F4EDE1]/30 underline-offset-4 hover:text-[#F4EDE1]"
                >
                  Back to unlock
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {unlocked && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-[#F4EDE1]/80 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                Unlocked: <span className="font-mono font-bold text-[#F4EDE1]">{accessCode}</span>
                {loaded.updatedAt && (
                  <span className="text-[#F4EDE1]/60"> · last saved {new Date(loaded.updatedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</span>
                )}
              </span>
            </p>
            <button
              type="button"
              onClick={handleLock}
              className="inline-flex items-center gap-1 text-[11px] text-[#F4EDE1]/60 underline decoration-[#F4EDE1]/30 underline-offset-4 hover:text-[#F4EDE1]"
            >
              <LogOut className="w-3 h-3" />
              <span>Lock on this device</span>
            </button>
          </div>

          {mustResetPin && (
            <form onSubmit={handleSetNewPin} className="p-3.5 rounded-xl bg-[#C99A44]/10 border border-[#C99A44]/60 space-y-2">
              <p className="text-xs font-semibold text-[#F4EDE1]">You got in with your recovery code. Set a new PIN to finish:</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className={labelCls} htmlFor="profile-pin-reset">New PIN</label>
                  <input
                    id="profile-pin-reset"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6 digits is stronger"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls} htmlFor="profile-pin-reset-confirm">Type it again</label>
                  <input
                    id="profile-pin-reset-confirm"
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={newPinConfirm}
                    onChange={(e) => setNewPinConfirm(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Same PIN"
                    className={inputCls}
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors disabled:opacity-50"
              >
                <Lock className="w-3.5 h-3.5" />
                <span>{busy ? 'Setting…' : 'Set my new PIN'}</span>
              </button>
              <p className="text-[11px] text-[#F4EDE1]/70 leading-relaxed">
                Until you set a new PIN, your profile can be read here but nothing new can be saved to it.
              </p>
            </form>
          )}

          {recoveredCodes && !mustResetPin && (
            <div className="p-3.5 rounded-xl bg-[#C99A44]/10 border border-[#C99A44]/60 space-y-2">
              <div className="flex items-center gap-2 text-[#C99A44] font-mono font-bold text-xs uppercase tracking-wider">
                <KeyRound className="w-4 h-4" />
                <span>Your codes changed — write them down now</span>
              </div>
              <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">Access code</p>
              <div className="text-2xl font-mono font-bold tracking-[0.2em] text-[#F4EDE1] text-center py-1">
                {recoveredCodes.accessCode}
              </div>
              <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">New recovery code</p>
              <div className="text-xl font-mono font-bold tracking-[0.15em] text-[#F4EDE1] text-center py-1">
                {recoveredCodes.recoveryCode}
              </div>
              <p className="text-xs text-[#F4EDE1] leading-relaxed">
                The recovery code you just used no longer works — this new one replaces it. Keep both codes
                somewhere safe, separate from your phone.
              </p>
              <button
                type="button"
                onClick={() => setRecoveredCodes(null)}
                className="px-3 py-1.5 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors"
              >
                I wrote them down
              </button>
            </div>
          )}

          <div>
            <label className={labelCls} htmlFor="profile-display-name">Preferred name or nickname (optional)</label>
            <input
              id="profile-display-name"
              type="text"
              value={loaded.displayName}
              onChange={(e) => setLoaded((prev) => ({ ...prev, displayName: e.target.value }))}
              placeholder="A name or nickname — only if you want one saved"
              className={inputCls}
            />
          </div>

          <div>
            <span className={labelCls}>What matters most right now?</span>
            <div className="flex flex-wrap gap-1.5">
              {NEED_OPTIONS.map((opt) => {
                const selected = loaded.needs.some((n) => n.need === opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => toggleNeed(opt.key)}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border transition-colors min-h-[44px] ${
                      selected
                        ? 'bg-[#C99A44] text-[#0E1512] border-[#C99A44] font-bold'
                        : 'bg-black/50 text-[#F4EDE1]/80 border-[#2B2B2B] hover:border-[#F4EDE1]/40'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {loaded.needs.map((n) => {
              const opt = NEED_OPTIONS.find((o) => o.key === n.need);
              return (
                <div key={n.need} className="flex flex-wrap items-center gap-2 mt-2 text-xs text-[#F4EDE1]/80">
                  <span className="font-semibold text-[#F4EDE1] min-w-[110px]">{opt?.label}</span>
                  <select
                    value={n.urgency}
                    onChange={(e) => updateNeed(n.need, { urgency: e.target.value as NeedUrgency })}
                    className="bg-black/80 border border-[#2B2B2B] rounded-lg px-2 py-1.5 text-xs text-[#F4EDE1]"
                    aria-label={`How urgent is ${opt?.label}`}
                  >
                    <option value="urgent">Urgent</option>
                    <option value="soon">Soon</option>
                    <option value="later">Later</option>
                  </select>
                  <select
                    value={n.status}
                    onChange={(e) => updateNeed(n.need, { status: e.target.value as NeedStatus })}
                    className="bg-black/80 border border-[#2B2B2B] rounded-lg px-2 py-1.5 text-xs text-[#F4EDE1]"
                    aria-label={`Status of ${opt?.label}`}
                  >
                    <option value="open">Not started</option>
                    <option value="in_progress">Working on it</option>
                    <option value="met">Taken care of</option>
                  </select>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleSave}
              disabled={busy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors disabled:opacity-50"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              <span>{busy ? 'Saving…' : 'Save profile (with my work on this device)'}</span>
            </button>
            <button
              type="button"
              onClick={handleLoadWork}
              disabled={busy || (!loaded.work && !loaded.intake)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-stone-800 hover:bg-stone-700 text-[#F4EDE1] text-xs font-medium border border-[#2B2B2B] transition-colors disabled:opacity-50"
              title="Replace the work on this device with the work saved in your profile"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#C99A44]" />
              <span>Load profile work onto this device</span>
            </button>
          </div>
          <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed">
            Saving copies your answers, needs, and the work currently on this device into your profile.
            Loading does the reverse — it replaces the work on this device with what is in your profile.
            Sessions saved only on this device (below) are not changed either way.
          </p>
        </div>
      )}
    </div>
  );
};
