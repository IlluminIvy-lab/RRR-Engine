import React, { useEffect, useState } from 'react';
import { CloudUpload, KeyRound, Lock, Unlock, RefreshCw, AlertCircle, CheckCircle2, LogOut, LifeBuoy, Download, Upload } from 'lucide-react';
import { buildProfileFile, parseProfileFile, serializeProfileFile, ProfileFileContents } from '../utils/profileFile';
import { createEmptyIntakeState } from './IntakeConversation';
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

const LS_USERNAME_KEY = 'rrr_profile_username';

// Username rules mirror the Worker exactly (workers/profiles-api,
// v3): lowercase, trimmed, single spaces; two words, or one word of
// at least 10 characters; letters, numbers, spaces, hyphens,
// underscores, apostrophes only.
const normalizeUsername = (input: string): string =>
  input.toLowerCase().trim().replace(/\s+/g, ' ');

const usernameProblem = (input: string): string | null => {
  const n = normalizeUsername(input);
  if (!n) return 'Choose a username.';
  if (n.length > 64) return 'That username is too long — keep it under 64 characters.';
  if (!/^[a-z0-9 _\-']+$/.test(n)) {
    return 'Use only letters, numbers, spaces, hyphens, or underscores in your username.';
  }
  if (n.length < 10 && n.split(' ').filter(Boolean).length < 2) {
    return 'Make it two words, or one word of at least 10 letters — something only you would pick.';
  }
  return null;
};

// A profile key is 12 code characters, usually typed XXXX-XXXX-XXXX.
// Anything else typed into the unlock field is treated as a username.
const looksLikeProfileKey = (input: string): boolean =>
  input.replace(/[^A-Za-z0-9]/g, '').length === 12;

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
  needs: { need: ProfileNeedKey; urgency: NeedUrgency; status: NeedStatus; updatedAt: string }[];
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
  const [justCreated, setJustCreated] = useState<{ accessCode: string; recoveryCode: string | null; username: string | null } | null>(null);
  const [showUnlockForm, setShowUnlockForm] = useState(false);
  const [showRecoverForm, setShowRecoverForm] = useState(false);
  const [recoverCodeInput, setRecoverCodeInput] = useState('');
  const [mustResetPin, setMustResetPin] = useState(false);
  const [recoveredCodes, setRecoveredCodes] = useState<{ accessCode: string; recoveryCode: string } | null>(null);
  const [newPin, setNewPin] = useState('');
  const [newPinConfirm, setNewPinConfirm] = useState('');
  const [usernameSupported, setUsernameSupported] = useState(false);
  const [createUsername, setCreateUsername] = useState('');
  const [savedUsername, setSavedUsername] = useState<string | null>(() => {
    try { return localStorage.getItem(LS_USERNAME_KEY); } catch { return null; }
  });
  const [hasUsername, setHasUsername] = useState(false);
  const [usernameInput, setUsernameInput] = useState('');

  const unlocked = !!token;

  const storeSession = (code: string, tok: string, username?: string | null) => {
    setAccessCode(code);
    setToken(tok);
    try {
      localStorage.setItem(LS_CODE_KEY, code);
      sessionStorage.setItem(SS_TOKEN_KEY, tok);
      if (username) {
        setSavedUsername(username);
        setHasUsername(true);
        localStorage.setItem(LS_USERNAME_KEY, username);
      }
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
    setSavedUsername(null);
    setHasUsername(false);
    try { localStorage.removeItem(LS_USERNAME_KEY); } catch {}
  };

  const applyProfile = (profile: Partial<CloudProfile>, updatedAt: string | null) => {
    const resolvedIntake = profile.intake || profile.work?.intake || null;
    setLoaded({
      displayName: profile.displayName || '',
      needs: (profile.needs || []).map((n) => ({ need: n.need, urgency: n.urgency, status: n.status, updatedAt: n.updatedAt || updatedAt || '' })),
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
    if (typeof data.hasUsername === 'boolean') setHasUsername(data.hasUsername);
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

  // Username unlock exists only once Worker v3 is deployed. The v2
  // health answer has no usernameUnlock flag, so until then no
  // username field is shown anywhere and the profile-key flow is the
  // only flow — unchanged.
  useEffect(() => {
    let cancelled = false;
    fetch(`${PROFILE_API}/health`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled && d && d.usernameUnlock === true) setUsernameSupported(true); })
      .catch(() => {});
    return () => { cancelled = true; };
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
    let normalizedUsername: string | null = null;
    if (usernameSupported) {
      const problem = usernameProblem(createUsername);
      if (problem) {
        setError(problem);
        return;
      }
      normalizedUsername = normalizeUsername(createUsername);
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
      // A profile loaded from a file (or already edited in this panel)
      // carries its own needs and answers — those go into the new
      // profile as-is, ahead of anything derived from the intake alone.
      const starterNeeds =
        loaded.needs.length > 0 ? loaded.needs.map((n) => ({ ...n, updatedAt: n.updatedAt || now })) : intakeNeeds;
      // Assessment answers record what the person actually tapped in
      // answer to "What matters most right now?" — they are NEVER
      // synthesized from detected needs (Case 001 fix, Dec 4, 2026:
      // intake keyword detection had marked "Work" as Ivy's chosen
      // priority when she never chose it).
      const starterAnswers = loaded.answers.filter((a) =>
        starterNeeds.some((n) => n.need === a.need)
      );
      const starter: Partial<CloudProfile> = {
        version: 1,
        displayName: loaded.displayName || intake?.extracted?.displayName || '',
        assessmentAnswers: starterAnswers,
        needs: starterNeeds,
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
        body: JSON.stringify({
          pin: createPin,
          profile: starter,
          ...(normalizedUsername ? { username: normalizedUsername } : {}),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || 'Could not create your profile.');
      storeSession(data.accessCode, data.token, data.username || normalizedUsername);
      setJustCreated({
        accessCode: data.accessCode,
        recoveryCode: data.recoveryCode || null,
        username: data.username || normalizedUsername,
      });
      setCreatePin('');
      setPinConfirm('');
      setCreateUsername('');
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
    const entered = unlockCode.trim();
    if (!entered && !accessCode) {
      setError('Enter your username or your profile key.');
      return;
    }
    if (!/^\d{4,6}$/.test(unlockPin)) {
      setError('Enter your PIN (4 to 6 digits).');
      return;
    }
    // Route by shape: a stored key on this device needs no typing;
    // typed input that is 12 code characters is the profile key;
    // anything else is the username.
    let body: { accessCode?: string; username?: string; pin: string };
    if (!entered && accessCode) {
      body = { accessCode, pin: unlockPin };
    } else if (looksLikeProfileKey(entered)) {
      body = { accessCode: entered, pin: unlockPin };
    } else {
      body = { username: normalizeUsername(entered), pin: unlockPin };
    }
    setBusy(true);
    try {
      const resp = await fetch(`${PROFILE_API}/profiles/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (data.usernameUnavailable) {
          throw new Error('Usernames are not turned on yet. Use your profile key and PIN for now.');
        }
        throw new Error(data.error || 'Username, profile key, or PIN not recognized.');
      }
      storeSession(data.accessCode, data.token, data.username || body.username || null);
      setUnlockPin('');
      setUnlockCode('');
      setShowUnlockForm(false);
      await fetchProfile(data.token, true);
      showToast('Profile unlocked on this device');
    } catch (err: any) {
      setError(err.message || 'Username, profile key, or PIN not recognized.');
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

  const handleSetUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!token) return;
    const problem = usernameProblem(usernameInput);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      const resp = await fetch(`${PROFILE_API}/profiles/me/username`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ username: normalizeUsername(usernameInput) }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.status === 401) {
        clearSession();
        setError('Your unlock session ended. Unlock your profile again.');
        return;
      }
      if (resp.status === 403 && data.mustResetPin) {
        setMustResetPin(true);
        setError('Set a new PIN first, then you can set a username.');
        return;
      }
      if (!resp.ok) {
        if (data.usernameUnavailable) {
          throw new Error('Usernames are not turned on yet. Your profile key and PIN still work as they are.');
        }
        throw new Error(data.error || 'Could not save that username.');
      }
      setSavedUsername(data.username || normalizeUsername(usernameInput));
      setHasUsername(true);
      try { localStorage.setItem(LS_USERNAME_KEY, data.username || normalizeUsername(usernameInput)); } catch {}
      setUsernameInput('');
      showToast('Username saved — it opens your profile with your PIN');
    } catch (err: any) {
      setError(err.message || 'Could not save that username.');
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
      // Only needs the person actually tapped are saved as answers;
      // detected needs stay needs, they do not become answers on save.
      const answers = loaded.answers.filter((a) =>
        mergedNeeds.some((n) => n.need === a.need)
      );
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

  // ---- Profile as a file: export / import (Dec 4, 2026) ----
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileNotice, setFileNotice] = useState<string | null>(null);

  const currentFileContents = (): ProfileFileContents => {
    const now = new Date().toISOString();
    const effectiveIntake = intake || loaded.intake || null;
    const derivedNeeds = (effectiveIntake?.extracted?.needs || []).map((n) => ({
      need: n.need,
      urgency: n.urgency,
      status: n.status,
      updatedAt: now,
    }));
    const needs = loaded.needs.length > 0 ? loaded.needs : derivedNeeds;
    // Answers are the person's own taps only — never derived from needs.
    const answers = loaded.answers.filter((a) => needs.some((n) => n.need === a.need));
    return {
      displayName: loaded.displayName.trim() || effectiveIntake?.extracted?.displayName || '',
      assessmentAnswers: answers,
      needs,
      work: {
        version: '1.0',
        exportedAt: now,
        lastTranslation: currentTranslation,
        applicationPackages,
        trackerItems,
        decisionHistory,
        ...(effectiveIntake ? { intake: effectiveIntake } : {}),
      },
      intake: effectiveIntake,
    };
  };

  const handleExportFile = () => {
    setFileError(null);
    setFileNotice(null);
    const contents = currentFileContents();
    const file = buildProfileFile(contents, new Date().toISOString(), loaded.updatedAt);
    const blob = new Blob([serializeProfileFile(file)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `RealReentryRegister_Profile_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setFileNotice('Profile file saved to this device.');
    showToast('Profile exported to a file');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    e.target.value = '';
    if (!selected) return;
    setFileError(null);
    setFileNotice(null);
    let text: string;
    try {
      text = await selected.text();
    } catch {
      setFileError('That file could not be read. Nothing was loaded.');
      return;
    }
    const result = parseProfileFile(text);
    if (!result.ok) {
      setFileError(result.error);
      return;
    }
    // Validation passed in full before anything here runs, so a bad
    // file can never half-load: existing data is only touched now.
    const pf = result.file.profile;
    onLoadProfileWork(pf.work);
    if (onLoadIntake) onLoadIntake(pf.intake || createEmptyIntakeState());
    setLoaded({
      displayName: pf.displayName,
      needs: pf.needs,
      answers: pf.assessmentAnswers,
      work: pf.work,
      intake: pf.intake,
      updatedAt: pf.profileUpdatedAt,
    });

    if (!token) {
      setFileNotice(
        'Profile loaded from the file onto this device. To keep it as a profile that works on any device, create a profile above or unlock yours — the loaded answers, needs, and work go in as they are.',
      );
      showToast('Profile loaded from file');
      return;
    }
    if (mustResetPin) {
      setFileNotice('Profile loaded from the file onto this device. Set a new PIN above, then tap Save profile to save it to your profile.');
      showToast('Profile loaded from file');
      return;
    }
    // Unlocked: restore straight into the server profile too, so the
    // file's contents are the profile, not just this device's copy.
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const profile: CloudProfile = {
        version: 1,
        displayName: pf.displayName,
        assessmentAnswers: pf.assessmentAnswers,
        needs: pf.needs,
        work: pf.work,
        ...(pf.intake ? { intake: pf.intake } : {}),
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
        setFileNotice('Profile loaded from the file onto this device. The unlock session had ended, so it was not saved to your profile — unlock your profile and tap Save profile.');
        return;
      }
      if (resp.status === 403 && data.mustResetPin) {
        setMustResetPin(true);
        setFileNotice('Profile loaded from the file onto this device. Set a new PIN above, then tap Save profile to save it to your profile.');
        return;
      }
      if (!resp.ok) throw new Error(data.error || 'save failed');
      setLoaded((prev) => ({ ...prev, updatedAt: data.updatedAt || now }));
      setFileNotice('Profile loaded from the file and saved to your profile. It is now the profile that opens on any device.');
      showToast('Profile loaded from file and saved');
    } catch {
      setFileNotice('Profile loaded from the file onto this device. Saving it to your profile did not go through — tap Save profile to try again.');
    } finally {
      setBusy(false);
    }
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
    // A tap here is the ONLY thing that records an assessment answer.
    // Needs detected from the intake conversation are triage notes, not
    // answers — presenting them as the person's chosen priority was the
    // Case 001 "Work was pre-selected" defect (Dec 4, 2026): the field
    // must start empty and show only what the person actually tapped.
    setLoaded((prev) => {
      const exists = prev.needs.find((n) => n.need === need);
      const now = new Date().toISOString();
      return {
        ...prev,
        needs: exists
          ? prev.needs.filter((n) => n.need !== need)
          : [...prev.needs, { need, urgency: 'soon' as NeedUrgency, status: 'open' as NeedStatus, updatedAt: now }],
        answers: exists
          ? prev.answers.filter((a) => a.need !== need)
          : [...prev.answers.filter((a) => a.need !== need), { need, answeredAt: now }],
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
        A profile is saved on the RealReentryRegister server, not just this phone. On this phone your
        PIN alone opens it. On a different phone or computer,
        {usernameSupported
          ? ' your username plus your PIN opens it — or the profile key plus your PIN —'
          : ' the profile key plus your PIN opens it,'}
        and your answers, needs, and work are there.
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
            <span>Your profile is created</span>
          </div>
          <p className="text-xs text-[#F4EDE1] leading-relaxed">
            Day to day, the only secret you need is <strong>your PIN</strong> — you chose it, and on
            this phone your profile is remembered, so the PIN alone opens it. The two codes below
            are backups, not things to memorize: the profile key is asked for only when you open
            your profile on a <em>different</em> phone or computer, and the recovery code is only
            for the day the PIN is forgotten.
          </p>
          {justCreated.username && (
            <>
              <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">Your username</p>
              <div className="text-2xl font-mono font-bold tracking-[0.1em] text-[#F4EDE1] text-center py-1">
                {justCreated.username}
              </div>
              <p className="text-xs text-[#F4EDE1] leading-relaxed">
                Your username plus your PIN opens your profile on any device. On this phone,
                the PIN alone is enough.
              </p>
            </>
          )}
          <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">Profile key (for a new device)</p>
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
            Keep the codes somewhere safe if you can — a note at home, or the profile file below,
            which carries your work and can be kept anywhere. If the PIN is forgotten, the recovery
            code opens the profile once and a new PIN is set. If both the PIN and the recovery code
            are lost, the profile cannot be opened — that limit is real, and it is why the PIN is
            the one worth remembering.
          </p>
          <button
            type="button"
            onClick={() => setJustCreated(null)}
            className="px-3 py-1.5 rounded-lg bg-[#C99A44] hover:bg-[#b88c3a] text-[#0E1512] font-bold text-xs transition-colors"
          >
            Done — my PIN is my key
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
                  <label className={labelCls} htmlFor="profile-code-unlock">
                    {usernameSupported ? 'Username or profile key' : 'Profile key (from your first device)'}
                  </label>
                  <input
                    id="profile-code-unlock"
                    type="text"
                    autoComplete="off"
                    value={unlockCode}
                    onChange={(e) => setUnlockCode(e.target.value)}
                    placeholder={usernameSupported ? 'Your username, or XXXX-XXXX-XXXX' : 'XXXX-XXXX-XXXX'}
                    className={inputCls}
                  />
                  {usernameSupported && (
                    <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed mt-1">
                      Either one works with your PIN: the username you chose, or the profile key
                      from your first device.
                    </p>
                  )}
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
                  {usernameSupported && (
                    <div>
                      <label className={labelCls} htmlFor="profile-username-new">Choose a username</label>
                      <input
                        id="profile-username-new"
                        type="text"
                        autoComplete="off"
                        value={createUsername}
                        onChange={(e) => setCreateUsername(e.target.value)}
                        placeholder="Two words, or one long word"
                        className={inputCls}
                      />
                      <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed mt-1">
                        Pick a username only you would pick — two words, or one word of at least
                        10 letters. Never your name, a birthday, or your release date. Your
                        username plus your PIN opens your profile on any device.
                      </p>
                    </div>
                  )}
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
                    This PIN is the one secret to remember — on this phone it alone opens your profile.
                    {usernameSupported
                      ? ' On a different device, your username plus your PIN opens it. Creating the profile also issues a profile key as a backup and a recovery code (only needed if the PIN is forgotten). Neither has to be memorized; both can be kept with the profile file below.'
                      : ' Creating the profile also issues a profile key (only needed on a different device) and a recovery code (only needed if the PIN is forgotten). Neither has to be memorized; both can be kept with the profile file below.'}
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
                <span>Your backup codes changed</span>
              </div>
              <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">Profile key (for a new device)</p>
              <div className="text-2xl font-mono font-bold tracking-[0.2em] text-[#F4EDE1] text-center py-1">
                {recoveredCodes.accessCode}
              </div>
              <p className="text-[11px] font-mono font-bold text-[#C99A44] uppercase tracking-wider">New recovery code</p>
              <div className="text-xl font-mono font-bold tracking-[0.15em] text-[#F4EDE1] text-center py-1">
                {recoveredCodes.recoveryCode}
              </div>
              <p className="text-xs text-[#F4EDE1] leading-relaxed">
                The recovery code you just used no longer works — this new one replaces it. Day to day
                your new PIN is the only secret you need; keep these codes somewhere safe if you can,
                for a new device or a forgotten PIN.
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

          {usernameSupported && (
            <form onSubmit={handleSetUsername} className="space-y-2">
              <div>
                <label className={labelCls} htmlFor="profile-username-set">
                  {hasUsername ? 'Change your username' : 'Add a username'}
                </label>
                <input
                  id="profile-username-set"
                  type="text"
                  autoComplete="off"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder={savedUsername || 'Two words, or one long word'}
                  className={inputCls}
                />
              </div>
              <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed">
                {savedUsername
                  ? `On this device your username is saved as "${savedUsername}". `
                  : ''}
                A username plus your PIN opens your profile on a different phone or computer, so
                the profile key is not the only way in. Pick a username only you would pick —
                never your name, a birthday, or your release date.
              </p>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#2F4A3E] hover:bg-[#3a5c4e] text-[#F4EDE1] font-bold text-xs border border-[#C99A44]/40 transition-colors disabled:opacity-50"
              >
                <KeyRound className="w-3.5 h-3.5 text-[#C99A44]" />
                <span>{busy ? 'Saving…' : hasUsername ? 'Change my username' : 'Add my username'}</span>
              </button>
            </form>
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
                // Selected means the person tapped it (an assessment
                // answer on record) — never merely that the need was
                // detected in their intake words.
                const selected = loaded.answers.some((a) => a.need === opt.key);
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
            {loaded.needs.some((n) => !loaded.answers.some((a) => a.need === n.need)) && (
              <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed mt-2">
                Needs listed below were spotted from your intake answers. Nothing above is
                selected until you tap it — tapping is what records your answer.
              </p>
            )}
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

      <div className="pt-3 border-t border-[#2F4A3E]/60 space-y-2">
        <span className={labelCls}>Your profile as a file</span>
        <p className="text-xs text-[#F4EDE1]/80 leading-relaxed">
          Export saves your profile — preferred name, answers, needs, intake, and work — as one file on
          this device. A file is how a profile moves when a person starts on one phone and finishes on
          another, or when a case is prepared ahead and loaded by the person it belongs to.
        </p>
        <p className="text-xs text-[#F4EDE1]/80 leading-relaxed">
          The file is plain, readable data. Anyone who has the file can read everything in it, so keep it
          somewhere safe — the same care as your codes. The file never contains your access code, PIN, or
          recovery code.
        </p>
        {fileError && (
          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-rose-950/40 border border-rose-800/50 text-xs text-rose-200">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>{fileError}</span>
          </div>
        )}
        {fileNotice && (
          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-emerald-950/40 border border-emerald-800/50 text-xs text-emerald-200">
            <CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>{fileNotice}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportFile}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#2F4A3E] hover:bg-[#3a5c4e] text-[#F4EDE1] font-bold text-xs border border-[#C99A44]/40 transition-colors min-h-[44px]"
          >
            <Download className="w-3.5 h-3.5 text-[#C99A44]" />
            <span>Export my profile to a file</span>
          </button>
          <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-stone-800 hover:bg-stone-700 text-[#F4EDE1] text-xs font-medium border border-[#2B2B2B] transition-colors cursor-pointer min-h-[44px]">
            <Upload className="w-3.5 h-3.5 text-[#C99A44]" />
            <span>Load a profile from a file</span>
            <input type="file" accept=".json,application/json" onChange={handleImportFile} className="hidden" />
          </label>
        </div>
        <p className="text-[11px] text-[#F4EDE1]/60 leading-relaxed">
          Loading a file replaces the answers, needs, intake, and work on this device with what is in the
          file. A file that is not a RealReentryRegister profile file is turned away and nothing changes.
        </p>
      </div>
    </div>
  );
};
