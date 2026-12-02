import React, { useState, useEffect, useRef } from 'react';
import { Header } from './components/Header';
import { CapabilityTranslatorView } from './components/CapabilityTranslatorView';
import { ResumeBuilderView } from './components/ResumeBuilderView';
import { ApplicationTrackerView } from './components/ApplicationTrackerView';
import { DecisionTreeEngine } from './components/DecisionTreeEngine';
import { UnifiedConsole } from './components/UnifiedConsole';
import { GeorgiaResourceVault } from './components/GeorgiaResourceVault';
import { ShareModal } from './components/ShareModal';
import { PageNavigationBar } from './components/common/PageNavigationBar';
import { SavedSessionsModal } from './components/SavedSessionsModal';
import { AIAdvisorChat } from './components/AIAdvisorChat';
import { EntryGate, ToolHome, EntryRoute } from './components/EntryGate';
import { TailoredHome } from './components/TailoredHome';
import { 
  AppMode, 
  TranslationResult, 
  FullApplicationPackage, 
  TrackerItem, 
  TrackerStage, 
  DecisionHistoryEntry,
  AppExportData,
  SavedSession
} from './types';
import { translateCapabilityOffline, generateFullPackageOffline } from './utils/offlineEngine';
import { normalizePackage } from './utils/provenance';
import {
  ProfileData,
  hasStoredProfile,
  createProfile,
  unlockProfile,
  persistProfile,
  writeStoredEnvelope,
  deleteStoredProfile,
  applyAssessmentAnswers,
  mergeDetectedNeeds,
  profileNeedsAsDetected,
  getProfileWork,
  setProfileWork,
  migrateLegacyWorkIntoProfile,
  setNeedStatus,
  freshTrackerItems,
  freshWorkState,
  persistLegacyWorkSet,
  LegacyPersistGate,
  readLegacySessions,
  persistLegacySessions,
  getProfileSessions,
  setProfileSessions,
} from './utils/profile';
import { wipeKey } from './utils/profileCrypto';
import {
  ProfileSyncSettings,
  SYNC_CONFLICT_MESSAGE,
  readSyncSettings,
  writeSyncSettings,
  clearSyncSettings,
  enableSync,
  disableSync,
  deleteKeptCopy,
  pushProfile,
  fetchRemoteProfile,
} from './utils/profileSync';
import type { ProfileCreateResult, ProfileRemoteUnlockResult } from './components/ProfileGate';
import type { DetectedNeed, NeedCategory } from './utils/needsTriage';

export default function App() {
  const [currentMode, setCurrentMode] = useState<AppMode>('unified');
  // Redesign Slice 1 (spec §§2–3): the 'unified' first screen is now three
  // entry surfaces — the opening-question gate, the baseline tool home,
  // and the existing Unified Console behind them. Nothing is saved in
  // this slice; the gate is shown on every fresh load.
  const [entryView, setEntryView] = useState<'gate' | 'toolhome' | 'console'>('gate');
  // Georgia Vault landing category: the gate's routing sets it to the
  // tapped need's category; every other navigation path resets to 'All'.
  // vaultMountKey forces a remount so the Vault opens on that category.
  const [vaultInitialCategory, setVaultInitialCategory] = useState<string>('All');
  const [vaultMountKey, setVaultMountKey] = useState(0);

  // Redesign Slice 2 (spec §§5–6, on-device half): the sealed profile.
  // `profile` is the decrypted profile, in memory only. The derived key
  // and salt live in refs — never in state, never in storage. At rest
  // the profile exists only as ciphertext (utils/profile). Locking
  // zeroes the key and drops the plaintext; the ciphertext survives a
  // lock. The privacy wipe destroys the ciphertext too (see
  // handleWipeSession).
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [profileExists, setProfileExists] = useState<boolean>(() => hasStoredProfile());
  const profileKeyRef = useRef<Uint8Array | null>(null);
  const profileSaltRef = useRef<string | null>(null);
  // Slice 3 lock fix: the one-shot gate the lock handler arms so the
  // legacy plaintext persist effects skip their lock-transition run
  // instead of writing the profile's work state to the plaintext keys
  // (see utils/profile — LegacyPersistGate).
  const legacyPersistGateRef = useRef(new LegacyPersistGate());
  // Assessment answers tapped before any profile exists — held to seed
  // a profile created later in the same visit.
  const pendingAssessmentRef = useRef<string[] | null>(null);

  // Redesign Slice 4 (spec §6, sync layer): the other-devices copy.
  // Settings live in utils/profileSync (handle + server version only,
  // never content); the state mirrors them for the tailored home, the
  // ref is what the save chain reads. Sync is opt-in per profile and
  // off by default — with no settings, nothing in this layer runs and
  // Slices 1–3 behave exactly as built.
  const [syncSettings, setSyncSettings] = useState<ProfileSyncSettings | null>(() => readSyncSettings());
  const syncSettingsRef = useRef<ProfileSyncSettings | null>(syncSettings);
  // Serializes encrypted saves (and their sync pushes) so rapid
  // changes can never race two version-checked writes.
  const persistChainRef = useRef<Promise<void>>(Promise.resolve());

  const applySyncSettings = (next: ProfileSyncSettings | null) => {
    syncSettingsRef.current = next;
    setSyncSettings(next);
  };

  const goToVault = (category: string) => {
    setVaultInitialCategory(category);
    setVaultMountKey((k) => k + 1);
    setCurrentMode('georgia_vault');
  };

  // Navigation wrapper: any route into the Vault other than the gate's
  // need routing opens it unfiltered, exactly as before Slice 1.
  const handleSelectMode = (mode: AppMode) => {
    if (mode === 'georgia_vault') {
      goToVault('All');
      return;
    }
    setCurrentMode(mode);
  };

  const handleEntryRoute = (route: EntryRoute) => {
    if (route.kind === 'vault') {
      goToVault(route.category);
      return;
    }
    setCurrentMode(route.mode);
  };
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isSavedSessionsOpen, setIsSavedSessionsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() => typeof navigator !== 'undefined' && !navigator.onLine);

  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      showToast('Network connected: Live AI Cloud Engine online');
    };
    const handleOffline = () => {
      setIsOffline(true);
      showToast('Offline Mode Active: Instant local capability engine & storage available');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // 1. Translation State (with localStorage persistence)
  const [currentTranslation, setCurrentTranslation] = useState<TranslationResult | null>(() => {
    try {
      const saved = localStorage.getItem('rrr_last_translation');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  // 2. Application Packages (Mode 2)
  const [applicationPackages, setApplicationPackages] = useState<FullApplicationPackage[]>(() => {
    try {
      const saved = localStorage.getItem('rrr_application_packages');
      // Normalize: upgrades packages saved under the old pre-provenance shape
      // (string bullets, no provenance fields) so old sessions keep working.
      return saved ? (JSON.parse(saved) as unknown[]).map(normalizePackage) : [];
    } catch {
      return [];
    }
  });

  // 3. Tracker Items (Mode 3)
  const [trackerItems, setTrackerItems] = useState<TrackerItem[]>(() => {
    try {
      const saved = localStorage.getItem('rrr_tracker_items');
      if (saved) return JSON.parse(saved);
    } catch {}

    // Default seeded tracker items — shared with the lock reset via
    // utils/profile, so a first visit and a post-lock visit start from
    // the same fresh state by construction.
    return freshTrackerItems();
  });

  // 4. Decision History (Mode 4)
  const [decisionHistory, setDecisionHistory] = useState<DecisionHistoryEntry[]>(() => {
    try {
      const saved = localStorage.getItem('rrr_decision_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // 5. Saved Sessions Management (Change 6)
  // Slice 3 session fix: this list follows the mode. With no profile
  // active it is the legacy plaintext list (rrr_saved_sessions). While
  // a profile is active it is the profile's own snapshot list
  // (profile.work.sessions) — the two lists are never merged, and the
  // profile's snapshots never touch the plaintext key. The mode-switch
  // handlers (create / unlock / lock / start over / wipe) swap the
  // list's contents as the mode changes.
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => readLegacySessions());
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  // Save changes to localStorage — ONLY while no profile is active.
  // Slice 3: with a profile active, these four work sets live inside
  // the encrypted profile instead (see the work-sync effect below), and
  // the plaintext legacy keys stay absent. With no profile active, the
  // legacy behavior is exactly what it was before the redesign — each
  // write goes through persistLegacyWorkSet, the one legacy write.
  // Slice 3 lock fix: these effects re-run on the render that locks the
  // profile (their `profile` dependency changes). The lock handler arms
  // the persist gate before changing any state; an armed effect
  // consumes its token and skips that one run, so the lock transition
  // itself never writes to a legacy key. Later runs — the person's own
  // post-lock work — write normally.
  useEffect(() => {
    if (profile) return;
    if (legacyPersistGateRef.current.consume('translation')) return;
    persistLegacyWorkSet('translation', currentTranslation);
  }, [currentTranslation, profile]);

  useEffect(() => {
    if (profile) return;
    if (legacyPersistGateRef.current.consume('packages')) return;
    persistLegacyWorkSet('packages', applicationPackages);
  }, [applicationPackages, profile]);

  useEffect(() => {
    if (profile) return;
    if (legacyPersistGateRef.current.consume('trackerItems')) return;
    persistLegacyWorkSet('trackerItems', trackerItems);
  }, [trackerItems, profile]);

  useEffect(() => {
    if (profile) return;
    if (legacyPersistGateRef.current.consume('decisionHistory')) return;
    persistLegacyWorkSet('decisionHistory', decisionHistory);
  }, [decisionHistory, profile]);

  // Slice 3 work-sync: while a profile is active, mirror the four work
  // sets into profile.work and re-encrypt, as they change — the same
  // save-as-it-happens rule Slice 2 set for the needs state. The JSON
  // comparison keeps profile-driven renders (needs merges, hydration)
  // from re-saving in a loop.
  useEffect(() => {
    if (!profile || !profileKeyRef.current) return;
    const held = getProfileWork(profile);
    const unchanged =
      JSON.stringify(held.trackerItems ?? null) === JSON.stringify(trackerItems) &&
      JSON.stringify(held.translation ?? null) === JSON.stringify(currentTranslation ?? null) &&
      JSON.stringify(held.packages ?? null) === JSON.stringify(applicationPackages) &&
      JSON.stringify(held.decisionHistory ?? null) === JSON.stringify(decisionHistory);
    if (unchanged) return;
    const next = cloneProfile(profile);
    setProfileWork(next, {
      trackerItems,
      translation: currentTranslation,
      packages: applicationPackages,
      decisionHistory,
    });
    saveProfile(next);
    // saveProfile is redefined per render; the refs it reads are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, trackerItems, currentTranslation, applicationPackages, decisionHistory]);

  // Session snapshots persist to the legacy plaintext key ONLY while
  // no profile is active — the same rule as the four work sets above
  // (Slice 3 session fix). While a profile is active, the sync effect
  // below mirrors the list into profile.work.sessions instead, and
  // rrr_saved_sessions is never written. The lock transition is gated
  // exactly like the work sets: locking arms the gate (the 'sessions'
  // token) before resetting the visible list to the legacy list, so
  // the lock's own render skips its write — a lock creates nothing and
  // rewrites nothing.
  useEffect(() => {
    if (profile) return;
    if (legacyPersistGateRef.current.consume('sessions')) return;
    persistLegacySessions(savedSessions);
  }, [savedSessions, profile]);

  // Slice 3 session-fix sync: while a profile is active, mirror the
  // snapshot list into profile.work.sessions and re-encrypt, as it
  // changes — the same save-as-it-happens rule as the work-sync effect
  // above, and the same JSON comparison to keep profile-driven renders
  // from re-saving in a loop.
  useEffect(() => {
    if (!profile || !profileKeyRef.current) return;
    const held = getProfileSessions(profile);
    if (JSON.stringify(held) === JSON.stringify(savedSessions)) return;
    const next = cloneProfile(profile);
    setProfileSessions(next, savedSessions);
    saveProfile(next);
    // saveProfile is redefined per render; the refs it reads are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, savedSessions]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // --- Slice 2: profile session handlers -----------------------------
  // Every mutation flows through saveProfile(), which updates the
  // in-memory copy and re-encrypts it to storage in the same step — so
  // a needs-state change is saved back, encrypted, as it happens.

  const cloneProfile = (p: ProfileData): ProfileData => JSON.parse(JSON.stringify(p)) as ProfileData;

  const saveProfile = (next: ProfileData) => {
    setProfile(next);
    const key = profileKeyRef.current;
    const salt = profileSaltRef.current;
    if (key && salt) {
      // Slice 4: saves chain — encrypt locally first, then, when the
      // other-devices copy is on, push the same profile version-
      // checked. A push that finds this device behind merges the
      // newest copy in (utils/profileSync) and the merged profile
      // replaces the in-memory one, with the plain conflict sentence
      // as a toast. With sync off, the chain is the Slice 2 save and
      // nothing else runs.
      persistChainRef.current = persistChainRef.current
        .then(async () => {
          await persistProfile(key, salt, next);
          if (!syncSettingsRef.current) return;
          // A lock or start-over since this save was queued ends the
          // chain's interest: the captured key is no longer the
          // session key.
          if (profileKeyRef.current !== key) return;
          const result = await pushProfile(key, salt, next);
          applySyncSettings(readSyncSettings());
          if (result.status === 'merged') {
            setProfile(result.profile);
            hydrateWorkFromProfile(result.profile);
            showToast(SYNC_CONFLICT_MESSAGE);
          }
        })
        .catch(() => {});
    }
  };

  // Slice 3: pull the profile's work sets into App state so the tools
  // show exactly what the profile holds. Sets the profile does not hold
  // leave App state as it is.
  const hydrateWorkFromProfile = (data: ProfileData) => {
    const work = getProfileWork(data);
    if (work.trackerItems !== undefined) setTrackerItems(work.trackerItems);
    if (work.translation !== undefined) setCurrentTranslation(work.translation);
    if (work.packages !== undefined) setApplicationPackages(work.packages);
    if (work.decisionHistory !== undefined) setDecisionHistory(work.decisionHistory);
  };

  const handleCreateProfile = async (
    pin: string,
    addressedAs?: string,
    syncHandle?: string,
  ): Promise<ProfileCreateResult> => {
    try {
      const created = await createProfile(pin);
      let data = created.profile;
      if (pendingAssessmentRef.current) {
        const seeded = cloneProfile(data);
        applyAssessmentAnswers(seeded, pendingAssessmentRef.current);
        data = seeded;
        pendingAssessmentRef.current = null;
      }
      if (addressedAs) {
        data = { ...data, preferences: { ...data.preferences, addressedAs } };
      }
      profileKeyRef.current = created.key;
      profileSaltRef.current = created.saltB64;
      await persistProfile(created.key, created.saltB64, data);
      // Slice 4: when the other-devices copy was turned on at
      // creation, the first push happens BEFORE anything else joins
      // the profile. A taken name or a failed push rolls the creation
      // back whole — the profile was just created and holds nothing
      // yet, and a person who asked for a kept copy never silently
      // gets a device-only profile instead.
      if (syncHandle) {
        const enabled = await enableSync(syncHandle, created.key, created.saltB64, data);
        if (enabled !== 'ok') {
          deleteStoredProfile();
          wipeKey(created.key);
          profileKeyRef.current = null;
          profileSaltRef.current = null;
          return enabled === 'handle-taken' ? 'handle-taken' : 'sync-failed';
        }
        applySyncSettings(readSyncSettings());
      } else {
        // A fresh device-only profile never inherits sync settings a
        // previous profile on this device left behind.
        clearSyncSettings();
        applySyncSettings(null);
      }
      // Slice 3 migration: work saved earlier in plaintext (before this
      // profile existed) moves into the encrypted profile, and the
      // plaintext copies are removed once the encrypted write lands.
      await migrateLegacyWorkIntoProfile(created.key, created.saltB64, data);
      // With sync on, the migrated state is pushed too, so the kept
      // copy holds the whole profile, not just its first save.
      if (syncHandle) {
        await pushProfile(created.key, created.saltB64, data);
        applySyncSettings(readSyncSettings());
      }
      setProfile(data);
      setProfileExists(true);
      // Session fix: the visible snapshot list becomes the profile's
      // own (empty at creation). The legacy plaintext list stays in
      // its key, untouched, and is listed again in no-profile mode.
      // Snapshots do NOT migrate — see utils/profile.
      setSavedSessions(getProfileSessions(data));
      setActiveSessionId(null);
      hydrateWorkFromProfile(data);
      showToast(
        syncHandle
          ? 'Profile saved — locked with the PIN, and kept for other devices'
          : 'Profile saved on this device — locked with the PIN',
      );
      return 'ok';
    } catch {
      return 'failed';
    }
  };

  const handleUnlockProfile = async (pin: string): Promise<boolean> => {
    const unlocked = await unlockProfile(pin);
    if (!unlocked) return false;
    let active = unlocked;
    let adoptedRemote = false;
    // Slice 4 newer-copy check: with the other-devices copy on, the
    // kept copy may be newer than this device's (another device saved
    // since this one last synced). The check runs BEFORE migration,
    // so legacy work on this device migrates into whichever copy
    // wins — never into a copy that is then replaced. A failed check
    // (offline, or the kept copy does not open with this PIN) leaves
    // the local unlock exactly as it was.
    const settings = syncSettingsRef.current;
    if (settings) {
      const remote = await fetchRemoteProfile(settings.handle, pin);
      if (remote.status === 'ok' && remote.serverVersion > settings.serverVersion) {
        writeStoredEnvelope(remote.envelope);
        active = { profile: remote.profile, key: remote.key, saltB64: remote.saltB64 };
        adoptedRemote = true;
        writeSyncSettings({
          handle: settings.handle,
          serverVersion: remote.serverVersion,
          lastSyncedAt: new Date().toISOString(),
        });
        applySyncSettings(readSyncSettings());
      }
    }
    profileKeyRef.current = active.key;
    profileSaltRef.current = active.saltB64;
    // Slice 3 migration, same as creation: any work set the profile
    // does not yet hold is copied in from the legacy plaintext keys and
    // the plaintext copies are removed (persist first, delete second).
    await migrateLegacyWorkIntoProfile(active.key, active.saltB64, active.profile);
    setProfile(active.profile);
    setProfileExists(true);
    // Session fix: the visible snapshot list becomes the profile's
    // own; the legacy plaintext list is not shown while a profile is
    // active and stays untouched in its key.
    setSavedSessions(getProfileSessions(active.profile));
    setActiveSessionId(null);
    hydrateWorkFromProfile(active.profile);
    showToast(adoptedRemote ? SYNC_CONFLICT_MESSAGE : 'Profile unlocked');
    return true;
  };

  // Slice 4: open a profile kept on another device. The sealed copy
  // is fetched and unlocked on this device (the PIN never leaves it),
  // stored here verbatim, and from then on this device holds the
  // profile too — saves on either device update the same kept copy.
  const handleRemoteUnlockProfile = async (
    handle: string,
    pin: string,
  ): Promise<ProfileRemoteUnlockResult> => {
    const remote = await fetchRemoteProfile(handle, pin);
    if (remote.status !== 'ok') return remote.status;
    writeStoredEnvelope(remote.envelope);
    profileKeyRef.current = remote.key;
    profileSaltRef.current = remote.saltB64;
    writeSyncSettings({
      handle: handle.trim(),
      serverVersion: remote.serverVersion,
      lastSyncedAt: new Date().toISOString(),
    });
    applySyncSettings(readSyncSettings());
    // Same activation as a local unlock, migration included: work
    // saved earlier in plaintext on THIS device joins the profile
    // for any set the kept copy does not already hold.
    await migrateLegacyWorkIntoProfile(remote.key, remote.saltB64, remote.profile);
    setProfile(remote.profile);
    setProfileExists(true);
    setSavedSessions(getProfileSessions(remote.profile));
    setActiveSessionId(null);
    hydrateWorkFromProfile(remote.profile);
    showToast('Profile unlocked');
    return 'ok';
  };

  // Slice 4: turn the other-devices copy on for the active profile
  // (the tailored home's control). The first push carries the whole
  // current profile.
  const handleEnableSync = async (handle: string): Promise<'ok' | 'handle-taken' | 'unreachable'> => {
    if (!profile || !profileKeyRef.current || !profileSaltRef.current) return 'unreachable';
    const result = await enableSync(handle, profileKeyRef.current, profileSaltRef.current, profile);
    if (result === 'ok') applySyncSettings(readSyncSettings());
    return result;
  };

  // Slice 4: turn the copy off. This device forgets the settings
  // either way; the result says whether the kept copy was deleted.
  const handleDisableSync = async (): Promise<'deleted' | 'copy-left'> => {
    const result = await disableSync();
    applySyncSettings(null);
    return result;
  };

  // Slice 3: mark a need addressed (or put it back) from the tailored
  // home / profile view; the change re-saves, encrypted, as it happens.
  const handleSetNeedStatus = (category: NeedCategory, status: 'active' | 'addressed') => {
    if (!profile || !profileKeyRef.current) return;
    const next = cloneProfile(profile);
    if (setNeedStatus(next, category, status)) {
      saveProfile(next);
    }
  };

  const handleUpdateAddressedAs = (value: string | undefined) => {
    if (!profile || !profileKeyRef.current) return;
    const next = cloneProfile(profile);
    next.preferences = { ...next.preferences };
    if (value) next.preferences.addressedAs = value;
    else delete next.preferences.addressedAs;
    saveProfile(next);
  };

  // Cheap restart (spec §6): the stored ciphertext is deleted for good
  // and the visit returns to the opening question / profile creation.
  const handleStartOverProfile = () => {
    // Session fix: arm the sessions gate token before any state
    // changes — deleting the profile also resets the visible snapshot
    // list to the legacy list, and that transition must not write the
    // sessions key (the profile's snapshots die with the ciphertext,
    // never into the plaintext list).
    legacyPersistGateRef.current.armSessions();
    // Slice 4: starting over deletes the kept copy too, when the
    // other-devices copy is on — the start-over confirm said so.
    if (syncSettingsRef.current) {
      void deleteKeptCopy();
      applySyncSettings(null);
    }
    deleteStoredProfile();
    wipeKey(profileKeyRef.current);
    profileKeyRef.current = null;
    profileSaltRef.current = null;
    pendingAssessmentRef.current = null;
    setProfile(null);
    setProfileExists(false);
    setSavedSessions(readLegacySessions());
    setActiveSessionId(null);
    showToast('Saved profile deleted — a new one can start from the opening question');
  };

  // Lock: back to the gate, in-memory key zeroed — and the profile is
  // fully CLOSED (Slice 3 lock fix). The work state is reset to the
  // fresh no-profile values, so nothing the profile held stays in App
  // memory: the tools show their fresh states, and there is nothing
  // migrated left for the legacy persist effects to write — on this
  // render (the persist gate is armed before any state changes, and
  // each effect skips its lock-transition run), on later interactions
  // in the locked session, or on close/reopen while locked (the
  // plaintext legacy keys simply do not exist to be read back). The
  // stored ciphertext is untouched by a lock — unlocking with the PIN
  // restores everything, work included. (The privacy wipe below is the
  // one that destroys it.)
  const handleLockProfile = () => {
    legacyPersistGateRef.current.armAll();
    wipeKey(profileKeyRef.current);
    profileKeyRef.current = null;
    profileSaltRef.current = null;
    setProfile(null);
    // Session fix: the visible snapshot list returns to the legacy
    // plaintext list, read back from its untouched key. The profile's
    // snapshots stay inside the ciphertext — nothing about them
    // appears in the plaintext list — and they are listed again on the
    // next unlock. The gate's 'sessions' token (armed above, with the
    // work sets) keeps this render's persist effect from writing the
    // sessions key at all.
    setSavedSessions(readLegacySessions());
    setActiveSessionId(null);
    const fresh = freshWorkState();
    setCurrentTranslation(fresh.translation);
    setApplicationPackages(fresh.packages);
    setTrackerItems(fresh.trackerItems);
    setDecisionHistory(fresh.decisionHistory);
    setCurrentMode('unified');
    setEntryView('gate');
    showToast('Profile locked — the saved profile stays on this device');
  };

  const handleAssessmentAnswered = (selectedChoiceIds: string[]) => {
    if (profile && profileKeyRef.current) {
      const next = cloneProfile(profile);
      if (applyAssessmentAnswers(next, selectedChoiceIds)) {
        saveProfile(next);
      }
    } else {
      pendingAssessmentRef.current = selectedChoiceIds;
    }
  };

  // Triage detections from the console / advisor, merged into the
  // persisted needs state and saved back (encrypted) as they happen.
  const handleNeedsDetected = (detected: DetectedNeed[]) => {
    if (!profile || !profileKeyRef.current || detected.length === 0) return;
    const next = cloneProfile(profile);
    if (mergeDetectedNeeds(next, detected)) {
      saveProfile(next);
    }
  };

  // Mode 1: Translate capability
  const handleTranslate = async (experienceText: string): Promise<TranslationResult | null> => {
    setIsLoading(true);
    // If browser is offline, use offline engine immediately
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const offlineData: TranslationResult = { ...translateCapabilityOffline(experienceText), engineSource: 'template' };
      setCurrentTranslation(offlineData);
      showToast('Offline Mode: Capability alignment generated locally (Saved)');
      setIsLoading(false);
      return offlineData;
    }

    try {
      const response = await fetch('/api/translate-capability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ experience: experienceText }),
      });

      if (!response.ok) {
        throw new Error('Failed to translate capabilities via API');
      }

      const data: TranslationResult = await response.json();
      data.rawExperience = experienceText;
      data.timestamp = new Date().toISOString();
      setCurrentTranslation(data);
      showToast('Capability Alignment Complete (Saved to local storage)');
      return data;
    } catch (err) {
      console.warn('Live API unreachable, using verified offline engine:', err);
      const fallbackData: TranslationResult = { ...translateCapabilityOffline(experienceText), engineSource: 'template' };
      setCurrentTranslation(fallbackData);
      showToast('Offline Engine: Capability alignment generated locally');
      return fallbackData;
    } finally {
      setIsLoading(false);
    }
  };

  // Console Mode 1 results arrive via /api/unified-chat inside
  // UnifiedConsole; lift them into App state so package generation uses
  // the same history the Translator path sets. Without this, a package
  // built console-first silently lost the person's experience
  // (Playwright trial finding, 2026-11-19).
  const handleTranslationReceived = (data: TranslationResult, rawText: string) => {
    const stamped: TranslationResult = {
      ...data,
      rawExperience: data.rawExperience ?? rawText,
      timestamp: data.timestamp ?? new Date().toISOString(),
    };
    setCurrentTranslation(stamped);
  };

  // Mode 2: Generate Full Application Package
  const handleGeneratePackage = async (
    targetTitle: string,
    candidateName: string = '',
    location: string = 'Atlanta, GA',
    industry: string = 'Logistics & Supply Chain'
  ): Promise<FullApplicationPackage | null> => {
    setIsLoading(true);

    // If browser is offline, use offline engine immediately
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const offlinePkg: FullApplicationPackage = { ...generateFullPackageOffline(targetTitle, candidateName, location, industry, currentTranslation), engineSource: 'template' };
      setApplicationPackages((prev) => [offlinePkg, ...prev.filter((p) => p.targetJobTitle !== offlinePkg.targetJobTitle)]);
      showToast(`Offline Mode: Application Package generated for "${targetTitle}"`);
      setIsLoading(false);
      return offlinePkg;
    }

    try {
      const response = await fetch('/api/generate-full-package', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetJobTitle: targetTitle,
          candidateName,
          cityStateZip: location,
          industrySector: industry,
          translatedData: currentTranslation,
        }),
      });

      if (!response.ok) throw new Error('Package generation failed');
      const data: FullApplicationPackage = await response.json();
      
      setApplicationPackages((prev) => [data, ...prev.filter((p) => p.targetJobTitle !== data.targetJobTitle)]);
      showToast(`Full Application Package generated for "${targetTitle}"`);
      return data;
    } catch (err) {
      console.warn('Live API generation failed, using offline engine templates:', err);
      const fallbackPkg: FullApplicationPackage = { ...generateFullPackageOffline(targetTitle, candidateName, location, industry, currentTranslation), engineSource: 'template' };
      setApplicationPackages((prev) => [fallbackPkg, ...prev.filter((p) => p.targetJobTitle !== fallbackPkg.targetJobTitle)]);
      showToast(`Offline Engine: Application package generated for "${targetTitle}"`);
      return fallbackPkg;
    } finally {
      setIsLoading(false);
    }
  };

  // Mode 3: Add item to tracker
  const handleAddTrackerItem = (item: Omit<TrackerItem, 'id' | 'dateAdded' | 'dateUpdated'>) => {
    const newItem: TrackerItem = {
      ...item,
      id: `track-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      dateAdded: new Date().toISOString(),
      dateUpdated: new Date().toISOString(),
    };
    setTrackerItems((prev) => [newItem, ...prev]);
    showToast(`Added "${item.company}" to Application Tracker`);
  };

  const handleUpdateTrackerStage = (id: string, newStage: TrackerStage) => {
    setTrackerItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        // Submission truth: moving an item back to Stage 1 (research) puts
        // it back in preparation — any recorded submission is cleared, so
        // no derived statement can keep claiming a submission the current
        // state no longer supports.
        if (newStage === 'STAGE 1: RESEARCH & TARGETING') {
          return {
            ...item,
            stage: newStage,
            submissionState: 'preparation' as const,
            submittedAt: undefined,
            dateUpdated: new Date().toISOString(),
          };
        }
        return { ...item, stage: newStage, dateUpdated: new Date().toISOString() };
      })
    );
    showToast(`Moved to ${newStage}`);
  };

  const handleDeleteTrackerItem = (id: string) => {
    setTrackerItems((prev) => prev.filter((item) => item.id !== id));
    showToast('Item removed from tracker');
  };

  const handleUpdateTrackerItem = (updated: TrackerItem) => {
    setTrackerItems((prev) =>
      prev.map((item) => (item.id === updated.id ? { ...updated, dateUpdated: new Date().toISOString() } : item))
    );
  };

  const handleClearTranslation = () => {
    setCurrentTranslation(null);
    showToast('Saved capability translation cleared');
  };

  const handleWipeSession = () => {
    // Existing wipe semantics, preserved exactly: the same four legacy
    // keys are removed and the same state is reset. Slice 2 adds one
    // thing, per spec §6 — the sealed profile ciphertext is destroyed
    // too. A profile survives a lock, not a wipe. Slice 3: the work
    // sets migrated into the profile live inside that ciphertext, so
    // destroying the profile destroys them with it; any legacy keys
    // still present are removed by the same four removals above.
    try {
      localStorage.removeItem('rrr_last_translation');
      localStorage.removeItem('rrr_application_packages');
      localStorage.removeItem('rrr_tracker_items');
      localStorage.removeItem('rrr_decision_history');
    } catch {}
    // Slice 4: the wipe destroys the kept copy too, when the
    // other-devices copy is on — best-effort, like every delete of
    // the copy; the local settings go either way.
    if (syncSettingsRef.current) {
      void deleteKeptCopy();
      applySyncSettings(null);
    }
    deleteStoredProfile();
    wipeKey(profileKeyRef.current);
    profileKeyRef.current = null;
    profileSaltRef.current = null;
    pendingAssessmentRef.current = null;
    setProfile(null);
    setProfileExists(false);
    // Session fix: the profile's snapshots are destroyed with its
    // ciphertext above. The visible list returns to the legacy
    // plaintext list — the wipe has never removed the sessions key
    // (pre-existing semantics: the four work keys and the profile go;
    // the no-profile snapshot list stays).
    if (profile) {
      setSavedSessions(readLegacySessions());
      setActiveSessionId(null);
    }
    setCurrentTranslation(null);
    setApplicationPackages([]);
    setTrackerItems([]);
    setDecisionHistory([]);
    setCurrentMode('unified');
    setEntryView('gate');
    showToast('Privacy Quick-Wipe Complete: All local session data purged');
  };

  const handleImportData = (data: AppExportData) => {
    if (data.lastTranslation) setCurrentTranslation(data.lastTranslation);
    if (data.applicationPackages && Array.isArray(data.applicationPackages)) {
      setApplicationPackages(data.applicationPackages.map(normalizePackage));
    }
    if (data.trackerItems && Array.isArray(data.trackerItems)) {
      setTrackerItems(data.trackerItems);
    }
    if (data.decisionHistory && Array.isArray(data.decisionHistory)) {
      setDecisionHistory(data.decisionHistory);
    }
    showToast('Session restored successfully from JSON backup');
  };

  // Session Management Handlers (Change 6)
  const handleSaveCurrentSession = (sessionName: string) => {
    const timestamp = new Date().toISOString();
    if (activeSessionId) {
      // Update existing session
      setSavedSessions((prev) =>
        prev.map((s) =>
          s.id === activeSessionId
            ? {
                ...s,
                name: sessionName || s.name,
                updatedAt: timestamp,
                currentTranslation,
                applicationPackages,
                trackerItems,
                decisionHistory,
              }
            : s
        )
      );
      showToast(`Session "${sessionName}" updated successfully`);
    } else {
      // Create new session
      const newId = `session-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`;
      const newSession: SavedSession = {
        id: newId,
        name: sessionName || `Career Session ${new Date().toLocaleDateString()}`,
        createdAt: timestamp,
        updatedAt: timestamp,
        currentTranslation,
        applicationPackages,
        trackerItems,
        decisionHistory,
      };
      setSavedSessions((prev) => [newSession, ...prev]);
      setActiveSessionId(newId);
      // Wording holds in both modes: with no profile the snapshot is in
      // the device's plain store; with a profile active it is inside
      // the sealed profile (session fix).
      showToast(`Session "${newSession.name}" saved on this device`);
    }
  };

  const handleLoadSession = (session: SavedSession) => {
    setCurrentTranslation(session.currentTranslation);
    setApplicationPackages((session.applicationPackages || []).map(normalizePackage));
    setTrackerItems(session.trackerItems || []);
    setDecisionHistory(session.decisionHistory || []);
    setActiveSessionId(session.id);
    setIsSavedSessionsOpen(false);
    showToast(`Loaded session: "${session.name}"`);
  };

  const handleNewBlankSession = () => {
    handleWipeSession();
    setActiveSessionId(null);
    setIsSavedSessionsOpen(false);
    showToast('Started new blank career session');
  };

  const handleDeleteSession = (sessionId: string) => {
    setSavedSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSessionId === sessionId) {
      setActiveSessionId(null);
    }
    showToast('Session snapshot deleted');
  };

  const handleRenameSession = (sessionId: string, newName: string) => {
    setSavedSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, name: newName, updatedAt: new Date().toISOString() } : s))
    );
    showToast('Session renamed');
  };

  const handleDuplicateSession = (session: SavedSession) => {
    const timestamp = new Date().toISOString();
    const cloned: SavedSession = {
      ...session,
      id: `session-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: `${session.name} (Copy)`,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    setSavedSessions((prev) => [cloned, ...prev]);
    showToast(`Created copy: "${cloned.name}"`);
  };

  const activePackage = applicationPackages[0] || null;

  return (
    <div className="min-h-screen bg-[#0B0F0E] text-[#F4EDE1] flex flex-col font-sans selection:bg-[#C99A44] selection:text-[#0B0F0E]">
      {/* Header Bar — slim brand-only header (2026-11-12 first-screen simplification) */}
      <Header isOffline={isOffline} />

      {/* Mode Navigation Bar (Change 2: Tabbed/Paginated Navigation).
          Hidden on the first screen ('unified'): the bar's "Unified Generation Console"
          chip, Prev/Next, and sessions button were half of the clutter Ivy flagged in
          her 2026-11-12 screenshot. The first screen now carries its own plain-language
          task cards and a small secondary text row instead. */}
      {currentMode !== 'unified' && (
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 pt-4">
          <PageNavigationBar
            currentMode={currentMode}
            onSelectMode={handleSelectMode}
            currentTranslation={currentTranslation}
            applicationPackages={applicationPackages}
            trackerItems={trackerItems}
            decisionHistory={decisionHistory}
            isOffline={isOffline}
            onOpenSavedSessions={() => setIsSavedSessionsOpen(true)}
          />
        </div>
      )}

      {/* Main Workspace Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-6">
        {currentMode === 'unified' && entryView === 'gate' && (
          <EntryGate
            onRoute={handleEntryRoute}
            onShowTools={() => setEntryView('toolhome')}
            onVoice={() => setEntryView('console')}
            profileExists={profileExists}
            onAssessmentAnswered={handleAssessmentAnswered}
            onCreateProfile={handleCreateProfile}
            onUnlockProfile={handleUnlockProfile}
            onRemoteUnlockProfile={handleRemoteUnlockProfile}
            syncHandle={syncSettings?.handle ?? null}
            onStartOverProfile={handleStartOverProfile}
            onProfileActive={() => setEntryView('toolhome')}
          />
        )}

        {currentMode === 'unified' && entryView !== 'gate' && (
          <>
            {/* Way back to the entry screen from the tool home / console.
                The PageNavigationBar is hidden in 'unified' mode, so these
                entry surfaces carry their own Home link. With a profile
                active, Home is the tailored home (Slice 3); without one,
                it is the opening-question gate. */}
            <div className="max-w-3xl mx-auto w-full pb-3">
              <button
                type="button"
                onClick={() => setEntryView(profile ? 'toolhome' : 'gate')}
                className="inline-flex items-center min-h-[44px] px-2 text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                ← Home
              </button>
            </div>

            {entryView === 'toolhome' &&
              (profile ? (
                <TailoredHome
                  profile={profile}
                  trackerItems={trackerItems}
                  currentTranslation={currentTranslation}
                  applicationPackages={applicationPackages}
                  decisionHistory={decisionHistory}
                  onNavigateMode={handleSelectMode}
                  onOpenConsole={() => setEntryView('console')}
                  onVoice={() => setEntryView('console')}
                  onOpenVaultCategory={goToVault}
                  onSetNeedStatus={handleSetNeedStatus}
                  onAssessmentAnswered={handleAssessmentAnswered}
                  onUpdateAddressedAs={handleUpdateAddressedAs}
                  onLockProfile={handleLockProfile}
                  syncHandle={syncSettings?.handle ?? null}
                  syncLastSyncedAt={syncSettings?.lastSyncedAt ?? null}
                  onEnableSync={handleEnableSync}
                  onDisableSync={handleDisableSync}
                />
              ) : (
                <ToolHome
                  onNavigateMode={handleSelectMode}
                  onOpenConsole={() => setEntryView('console')}
                  onVoice={() => setEntryView('console')}
                />
              ))}

            {entryView === 'console' && (
              <>
                <UnifiedConsole
                  onTranslate={handleTranslate}
                  onTranslationReceived={handleTranslationReceived}
                  onGeneratePackage={handleGeneratePackage}
                  onAddItemToTracker={handleAddTrackerItem}
                  isLoading={isLoading}
                  onNavigateMode={handleSelectMode}
                  onNeedsDetected={profile ? handleNeedsDetected : undefined}
                />

                {/* Secondary actions — small text links at the bottom of the console
                    screen, not buttons (2026-11-12 spec). */}
                <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-5 pb-1 text-xs text-[#F4EDE1]/70">
                  <button
                    type="button"
                    onClick={() => setCurrentMode('advisor')}
                    className="underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors py-1"
                  >
                    AI Advisor
                  </button>
                  <span aria-hidden="true" className="text-[#C99A44]">·</span>
                  <button
                    type="button"
                    onClick={() => setIsSavedSessionsOpen(true)}
                    className="underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors py-1"
                  >
                    Saved on this device
                  </button>
                  <span aria-hidden="true" className="text-[#C99A44]">·</span>
                  <button
                    type="button"
                    onClick={() => setIsShareModalOpen(true)}
                    className="underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors py-1"
                  >
                    Share
                  </button>
                  {profile && (
                    <>
                      <span aria-hidden="true" className="text-[#C99A44]">·</span>
                      <button
                        type="button"
                        onClick={handleLockProfile}
                        className="underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors py-1"
                      >
                        Lock profile
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {currentMode === 'translator' && (
          <CapabilityTranslatorView
            onTranslate={handleTranslate}
            currentResult={currentTranslation}
            isLoading={isLoading}
            onSendToDecisionTree={() => setCurrentMode('decision_tree')}
            onClearTranslation={handleClearTranslation}
          />
        )}

        {currentMode === 'resume_builder' && (
          <ResumeBuilderView
            currentPackage={activePackage}
            currentTranslation={currentTranslation}
            onGeneratePackage={handleGeneratePackage}
            onSavePackage={(pkg) => {
              setApplicationPackages((prev) => [pkg, ...prev.filter((p) => p.targetJobTitle !== pkg.targetJobTitle)]);
              showToast('Package updated');
            }}
            onSendToTracker={(company, role) => {
              // Submission truth: a generated package is PREPARATION, not a
              // submission. The item enters at Stage 1 with submissionState
              // 'preparation'; only the participant can mark it submitted.
              handleAddTrackerItem({
                company,
                role,
                stage: 'STAGE 1: RESEARCH & TARGETING',
                corridor: 'Atlanta Metro',
                notes: 'Employment package generated in the Resume Builder — prepared, not yet submitted.',
                nextImmediateAction: 'Submit tailored application packet and follow up with hiring team in 48 hours.',
                fairChancePolicyNotes: 'Fair-chance policy not yet verified for this employer.',
                priority: 'high',
                status: 'active',
                submissionState: 'preparation',
              });
              setCurrentMode('tracker');
            }}
            isLoading={isLoading}
          />
        )}

        {currentMode === 'tracker' && (
          <ApplicationTrackerView
            items={trackerItems}
            onAddItem={handleAddTrackerItem}
            onUpdateStage={handleUpdateTrackerStage}
            onDeleteItem={handleDeleteTrackerItem}
            onUpdateItem={handleUpdateTrackerItem}
          />
        )}

        {currentMode === 'decision_tree' && (
          <DecisionTreeEngine
            history={decisionHistory}
            onLogEntry={(entry) => setDecisionHistory((prev) => [...prev, entry])}
            onResetTree={() => {
              setDecisionHistory([]);
              showToast('Decision Tree reset');
            }}
            onSwitchToTranslator={() => setCurrentMode('translator')}
          />
        )}

        {currentMode === 'advisor' && (
          <AIAdvisorChat
            currentTranslation={currentTranslation}
            applicationPackages={applicationPackages}
            trackerItems={trackerItems}
            decisionHistory={decisionHistory}
            onNavigateMode={handleSelectMode}
            profileNeeds={profile ? profileNeedsAsDetected(profile) : undefined}
            onNeedsDetected={profile ? handleNeedsDetected : undefined}
          />
        )}

        {currentMode === 'georgia_vault' && (
          <GeorgiaResourceVault key={vaultMountKey} initialCategory={vaultInitialCategory} />
        )}
      </main>

      {/* Saved Sessions Snapshots Modal (Change 6) */}
      <SavedSessionsModal
        isOpen={isSavedSessionsOpen}
        onClose={() => setIsSavedSessionsOpen(false)}
        savedSessions={savedSessions}
        activeSessionId={activeSessionId}
        onSaveCurrentSession={handleSaveCurrentSession}
        onLoadSession={handleLoadSession}
        onNewBlankSession={handleNewBlankSession}
        onDeleteSession={handleDeleteSession}
        onRenameSession={handleRenameSession}
        onDuplicateSession={handleDuplicateSession}
        onWipeSession={handleWipeSession}
        onLockProfile={profile ? handleLockProfile : undefined}
        currentTranslation={currentTranslation}
        applicationPackages={applicationPackages}
        trackerItems={trackerItems}
        decisionHistory={decisionHistory}
      />

      {/* Share & Cloud Sync Modal */}
      <ShareModal
        isOpen={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        currentTranslation={currentTranslation}
        applicationPackages={applicationPackages}
        trackerItems={trackerItems}
        decisionHistory={decisionHistory}
        onImportData={handleImportData}
      />

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 bg-[#2F4A3E] border border-[#C99A44]/60 text-[#F4EDE1] px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs font-mono animate-in fade-in duration-200">
          <span className="w-2 h-2 rounded-full bg-[#C99A44]"></span>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Print Stylesheet Clean Header for Direct Printing */}
      <footer className="border-t border-[#F4EDE1]/15 bg-[#0B0F0E] py-4 text-center text-xs font-mono text-[#F4EDE1]/60 print:hidden">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span><a href="https://rrr-landing.onrender.com" className="underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors">RealReentryRegister™</a> — Reentry Tools, All in One Place • Georgia</span>
          <span className="text-[#C99A44]">Make the system visible. Make the path clearer.</span>
        </div>
      </footer>
    </div>
  );
}
