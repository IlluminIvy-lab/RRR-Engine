import React, { useState, useEffect } from 'react';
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
import { ProfileSyncPanel } from './components/ProfileSyncPanel';
import { AIAdvisorChat } from './components/AIAdvisorChat';
import { HumanReviewPanel, buildHumanReviewPacket } from './components/HumanReviewPanel';
import { EntryGate, ToolHome, EntryRoute } from './components/EntryGate';
import { IntakeConversation, createEmptyIntakeState } from './components/IntakeConversation';
import { 
  AppMode, 
  TranslationResult, 
  FullApplicationPackage, 
  TrackerItem, 
  TrackerStage, 
  DecisionHistoryEntry,
  AppExportData,
  SavedSession,
  IntakeProfileData,
  CloudProfile,
} from './types';
import { translateCapabilityOffline, generateFullPackageOffline } from './utils/offlineEngine';
import { normalizePackage } from './utils/provenance';
import { sanitizeTranslationResult } from './utils/translationSanitize';

const PROFILE_API = 'https://rrr-profiles-api.shawantonio.workers.dev';

export default function App() {
  const hasProfileToken = () => {
    try { return !!sessionStorage.getItem('rrr_profile_token'); } catch { return false; }
  };
  // Navigation state survives a reload (Case 001 fix, Dec 4, 2026):
  // saving a resume PDF on iOS can restart the webview, and the app
  // used to reboot to the first screen, so the user experienced the
  // restart as "all my work is gone." The mode/view are kept in
  // localStorage and restored on boot; the work itself was already
  // persisted — now the person lands back where they were, too.
  const readNavState = (): { mode: AppMode; entryView: 'gate' | 'intake' | 'toolhome' | 'console' } | null => {
    try {
      const raw = localStorage.getItem('rrr_nav_state');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const modes: AppMode[] = ['unified', 'translator', 'resume_builder', 'tracker', 'decision_tree', 'advisor', 'georgia_vault'];
      const views = ['gate', 'intake', 'toolhome', 'console'];
      if (modes.includes(parsed.mode) && views.includes(parsed.entryView)) {
        return { mode: parsed.mode, entryView: parsed.entryView };
      }
    } catch {}
    return null;
  };
  const savedNav = readNavState();
  const [currentMode, setCurrentMode] = useState<AppMode>(() => savedNav?.mode ?? 'unified');
  const [profileUnlocked, setProfileUnlocked] = useState<boolean>(() => hasProfileToken());
  const [entryView, setEntryView] = useState<'gate' | 'intake' | 'toolhome' | 'console'>(() => {
    if (hasProfileToken()) return 'toolhome';
    // Without an unlocked profile only the local-data views restore;
    // the tailored home needs the profile session behind it.
    if (savedNav && savedNav.mode === 'unified' && savedNav.entryView === 'intake') return 'intake';
    if (savedNav && savedNav.mode === 'unified' && savedNav.entryView === 'console') return 'console';
    return 'gate';
  });

  useEffect(() => {
    try {
      localStorage.setItem('rrr_nav_state', JSON.stringify({ mode: currentMode, entryView }));
    } catch {}
  }, [currentMode, entryView]);
  // Georgia Vault landing category: the intake plan's routing sets it to the
  // recommended category; every other navigation path resets to 'All'.
  // vaultMountKey forces a remount so the Vault opens on that category.
  const [vaultInitialCategory, setVaultInitialCategory] = useState<string>('All');
  const [vaultMountKey, setVaultMountKey] = useState(0);
  const [intakeExperiencePrefill, setIntakeExperiencePrefill] = useState<string>('');

  const goToVault = (category: string) => {
    setVaultInitialCategory(category);
    setVaultMountKey((k) => k + 1);
    setCurrentMode('georgia_vault');
  };

  // Navigation wrapper: any route into the Vault other than plan routing
  // opens it unfiltered.
  const handleSelectMode = (mode: AppMode) => {
    if (mode === 'georgia_vault') {
      goToVault('All');
      return;
    }
    setCurrentMode(mode);
  };

  const handleEntryRoute = (route: EntryRoute, prefillExperience?: string) => {
    if (prefillExperience) {
      setIntakeExperiencePrefill(prefillExperience);
    }
    if (route.kind === 'vault') {
      goToVault(route.category);
      return;
    }
    setCurrentMode(route.mode);
  };
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isReviewOpen, setIsReviewOpen] = useState(false);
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
      // Sanitize on load too: a result saved before the Case 001 fixes
      // can still carry placeholder skills or a healthcare-setting
      // target, and it should not be shown that way again.
      return saved ? sanitizeTranslationResult(JSON.parse(saved)) : null;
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
      if (saved) {
        const parsed = JSON.parse(saved) as TrackerItem[];
        // Drop the old factory seeds if they are still sitting untouched
        // in storage from before this fix; a seed the user actually
        // edited or advanced no longer matches and is kept.
        return parsed.filter(
          (i) =>
            !(
              (i.id === 'track-seed-1' && i.company === 'Grady Health System') ||
              (i.id === 'track-seed-2' && i.company === 'IBEW Local 613 (Atlanta Electrical JATC)')
            ) || i.stage !== (i.id === 'track-seed-1' ? 'STAGE 1: RESEARCH & TARGETING' : 'STAGE 2: APPLICATION & OUTREACH')
        );
      }
    } catch {}

    // No seeded items (Case 001 fix, Dec 4, 2026): the old defaults put
    // two invented employer targets — one of them a hospital system —
    // on a brand-new user's board, and the tailored home then presented
    // one as that user's "Needs attention now." A new board starts
    // empty; everything on it must be the user's own work.
    return [];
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
  const [savedSessions, setSavedSessions] = useState<SavedSession[]>(() => {
    try {
      const saved = localStorage.getItem('rrr_saved_sessions');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  // 6. Conversational Intake State (saved immediately offline + synced to profile)
  const [intakeState, setIntakeState] = useState<IntakeProfileData>(() => {
    try {
      const saved = localStorage.getItem('rrr_intake_state');
      if (saved) {
        const parsed = JSON.parse(saved) as IntakeProfileData;
        if (parsed && Array.isArray(parsed.messages)) return parsed;
      }
    } catch {}
    return createEmptyIntakeState();
  });

  // Save changes to localStorage
  useEffect(() => {
    try {
      if (currentTranslation) {
        localStorage.setItem('rrr_last_translation', JSON.stringify(currentTranslation));
      } else {
        localStorage.removeItem('rrr_last_translation');
      }
    } catch {}
  }, [currentTranslation]);

  useEffect(() => {
    try {
      localStorage.setItem('rrr_application_packages', JSON.stringify(applicationPackages));
    } catch {}
  }, [applicationPackages]);

  useEffect(() => {
    try {
      localStorage.setItem('rrr_tracker_items', JSON.stringify(trackerItems));
    } catch {}
  }, [trackerItems]);

  useEffect(() => {
    try {
      localStorage.setItem('rrr_decision_history', JSON.stringify(decisionHistory));
    } catch {}
  }, [decisionHistory]);

  useEffect(() => {
    try {
      localStorage.setItem('rrr_saved_sessions', JSON.stringify(savedSessions));
    } catch {}
  }, [savedSessions]);

  useEffect(() => {
    try {
      localStorage.setItem('rrr_intake_state', JSON.stringify(intakeState));
    } catch {}
  }, [intakeState]);

  const syncIntakeToServerProfile = async (nextIntake: IntakeProfileData) => {
    let tok: string | null = null;
    try {
      tok = sessionStorage.getItem('rrr_profile_token');
    } catch {}
    if (!tok || (typeof navigator !== 'undefined' && !navigator.onLine)) return;

    try {
      const meResp = await fetch(`${PROFILE_API}/profiles/me`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      if (!meResp.ok) return;
      const meData = await meResp.json();
      if (meData.mustResetPin) return;
      const existing = (meData.profile || {}) as Partial<CloudProfile>;
      const now = new Date().toISOString();
      const existingNeeds = existing.needs || [];
      const mergedNeeds =
        existingNeeds.length > 0
          ? existingNeeds
          : nextIntake.extracted.needs.map((n) => ({
              need: n.need,
              urgency: n.urgency,
              status: n.status,
              updatedAt: now,
            }));
      // Assessment answers are only what the person actually tapped in
      // the profile panel. Detected needs must never be written back as
      // answers — that is what made "Work" look like a chosen priority
      // in Case 001 (Dec 4, 2026).
      const mergedAnswers = existing.assessmentAnswers || [];

      const updatedProfile: CloudProfile = {
        version: 1,
        displayName: existing.displayName || nextIntake.extracted.displayName || '',
        assessmentAnswers: mergedAnswers,
        needs: mergedNeeds,
        work: {
          version: existing.work?.version || '1.0',
          exportedAt: now,
          lastTranslation: currentTranslation,
          applicationPackages,
          trackerItems,
          decisionHistory,
          intake: nextIntake,
        },
        intake: nextIntake,
        updatedAt: now,
      };

      await fetch(`${PROFILE_API}/profiles/me`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ profile: updatedProfile }),
      });
    } catch {}
  };

  const handleUpdateIntake = (nextIntake: IntakeProfileData) => {
    setIntakeState(nextIntake);
    syncIntakeToServerProfile(nextIntake);
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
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

      const data: TranslationResult = sanitizeTranslationResult(await response.json());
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
      ...sanitizeTranslationResult(data),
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

  const handleWipeSession = (includeSavedSessions = false) => {
    try {
      localStorage.removeItem('rrr_last_translation');
      localStorage.removeItem('rrr_application_packages');
      localStorage.removeItem('rrr_tracker_items');
      localStorage.removeItem('rrr_decision_history');
      localStorage.removeItem('rrr_intake_state');
      if (includeSavedSessions) {
        localStorage.removeItem('rrr_saved_sessions');
      }
    } catch {}
    setCurrentTranslation(null);
    setApplicationPackages([]);
    setTrackerItems([]);
    setDecisionHistory([]);
    setIntakeState(createEmptyIntakeState());
    setIntakeExperiencePrefill('');
    if (includeSavedSessions) {
      setSavedSessions([]);
      setActiveSessionId(null);
    }
    setCurrentMode('unified');
    setEntryView('gate');
    showToast('Privacy Quick-Wipe Complete: All local session data purged');
  };

  const handleImportData = (data: AppExportData) => {
    // A restore replaces the work as it is in the source — including an
    // empty translation slot. Only skip when the key is absent entirely
    // (older partial payloads), never when it is present and null.
    if ('lastTranslation' in data) setCurrentTranslation(data.lastTranslation ?? null);
    if (data.applicationPackages && Array.isArray(data.applicationPackages)) {
      setApplicationPackages(data.applicationPackages.map(normalizePackage));
    }
    if (data.trackerItems && Array.isArray(data.trackerItems)) {
      setTrackerItems(data.trackerItems);
    }
    if (data.decisionHistory && Array.isArray(data.decisionHistory)) {
      setDecisionHistory(data.decisionHistory);
    }
    if (data.intake && Array.isArray(data.intake.messages)) {
      setIntakeState(data.intake);
    }
    showToast('Session restored successfully');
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
      showToast(`Session "${newSession.name}" saved to local storage`);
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

  // State 2 tailored home (spec §4), built from state this App already
  // owns. The urgent card leads with the person's own stated priority —
  // the top open need from their intake/profile — and only falls back
  // to a tracker item when no need is on record (Case 001 fix,
  // Dec 4, 2026: Ivy stated housing came first and the card still
  // pushed a job application, because it read the tracker and never
  // looked at her stated needs).
  const NEED_VAULT_CATEGORY: Record<string, string> = {
    sleep: 'Housing & Support',
    food: 'Food Assistance',
    paperwork: 'Vital Records & DDS',
    transport: 'Transit & Mobility',
    money: 'Second Chance Banking',
    work: 'Employment & Job Placement',
    other: 'Legal Aid',
  };
  const NEED_LABEL: Record<string, string> = {
    sleep: 'A place to sleep',
    food: 'Food',
    transport: 'Getting to places',
    work: 'Work',
    paperwork: 'Paperwork or ID',
    money: 'Money or banking',
    other: 'Something else',
  };
  const urgencyRank = (u: string) => (u === 'urgent' ? 0 : u === 'soon' ? 1 : 2);
  const openNeeds = intakeState.extracted.needs
    .filter((n) => n.status !== 'met')
    // Basic needs outrank work when both are open: a job lead is not
    // the next step for a person who said housing comes first.
    .sort((a, b) => {
      const aBasic = a.need === 'work' ? 1 : 0;
      const bBasic = b.need === 'work' ? 1 : 0;
      if (aBasic !== bBasic) return aBasic - bBasic;
      return urgencyRank(a.urgency) - urgencyRank(b.urgency);
    });
  const topNeed = openNeeds[0] || null;
  const urgentTrackerItem =
    trackerItems.find((i) => i.status === 'active' && i.priority === 'high') ||
    trackerItems.find((i) => i.status === 'active') ||
    null;
  const tailoredHome = profileUnlocked
    ? {
        urgentLabel: topNeed
          ? `${topNeed.summary || NEED_LABEL[topNeed.need] || 'Your stated priority'} — this is the need marked ${
              topNeed.urgency === 'urgent' ? 'urgent' : topNeed.urgency
            } in your own answers. Georgia Resource Vault listings are one tap away.`
          : urgentTrackerItem
            ? `${urgentTrackerItem.role} — ${urgentTrackerItem.company}. Next: ${urgentTrackerItem.nextImmediateAction}`
            : null,
        urgentAction: topNeed
          ? () => goToVault(NEED_VAULT_CATEGORY[topNeed.need] || 'All')
          : urgentTrackerItem
            ? () => handleSelectMode('tracker')
            : null,
        inProgress: [
          ...(intakeState.plan || intakeState.messages.some((m) => m.sender === 'user')
            ? [{
                label: intakeState.plan ? 'Starting plan & intake' : 'Intake conversation',
                detail: intakeState.plan
                  ? `${intakeState.plan.steps.length} step${intakeState.plan.steps.length === 1 ? '' : 's'} — tap to reopen.`
                  : 'Conversation in progress — tap to continue.',
                action: () => {
                  setCurrentMode('unified');
                  setEntryView('intake');
                },
              }]
            : []),
          ...(currentTranslation
            ? [{
                label: 'Capability translation',
                detail: currentTranslation.commercialTitle || 'Translation in progress — tap to reopen.',
                action: () => handleSelectMode('translator'),
              }]
            : []),
          ...(activePackage
            ? [{
                label: 'Resume and cover letter package',
                detail: 'Application package in progress — tap to reopen.',
                action: () => handleSelectMode('resume_builder'),
              }]
            : []),
          ...(trackerItems.length > 0
            ? [{
                label: 'Application tracker',
                detail: `${trackerItems.length} target${trackerItems.length === 1 ? '' : 's'} on the board — tap to reopen.`,
                action: () => handleSelectMode('tracker'),
              }]
            : []),
        ],
        onOpenProfile: () => setIsSavedSessionsOpen(true),
      }
    : null;

  return (
    <div className="relative min-h-screen bg-[#0E1512] text-[#F4EDE1] flex flex-col font-sans selection:bg-[#C99A44] selection:text-[#0E1512]">
      {/* The Gold Path (design mix, Dec 2, 2026 — app-wide): one long
          gold line down the left side of every screen, with node dots.
          Purely decorative; content keeps its normal padding. */}
      <div aria-hidden="true" className="fixed inset-y-0 left-[5px] sm:left-[9px] w-px bg-[#C99A44]/35 z-30 pointer-events-none">
        <span className="absolute left-1/2 -translate-x-1/2 top-[18%] w-[5px] h-[5px] rounded-full bg-[#C99A44]" />
        <span className="absolute left-1/2 -translate-x-1/2 top-[50%] w-[5px] h-[5px] rounded-full bg-[#C99A44]" />
        <span className="absolute left-1/2 -translate-x-1/2 top-[82%] w-[5px] h-[5px] rounded-full bg-[#C99A44]" />
      </div>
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
            onBegin={() => setEntryView('intake')}
            onContinue={() => setIsSavedSessionsOpen(true)}
          />
        )}

        {currentMode === 'unified' && entryView !== 'gate' && (
          <>
            {/* Way back to the entry screen from intake / tool home / console.
                The PageNavigationBar is hidden in 'unified' mode, so these
                entry surfaces carry their own Home link. */}
            <div className="max-w-3xl mx-auto w-full pb-3">
              <button
                type="button"
                onClick={() => setEntryView('gate')}
                className="inline-flex items-center min-h-[44px] px-2 text-sm text-[#F4EDE1]/85 underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors"
              >
                ← Home
              </button>
            </div>

            {entryView === 'intake' && (
              <IntakeConversation
                intake={intakeState}
                onUpdateIntake={handleUpdateIntake}
                onRouteStep={handleEntryRoute}
                onBrowseTools={() => setEntryView('toolhome')}
                onOpenProfile={() => setIsSavedSessionsOpen(true)}
                onHumanReview={() => setIsReviewOpen(true)}
                profileUnlocked={profileUnlocked}
              />
            )}

            {entryView === 'toolhome' && (
              <ToolHome
                onNavigateMode={handleSelectMode}
                onOpenConsole={() => setEntryView('console')}
                onVoice={() => setEntryView('console')}
                onHumanReview={() => setIsReviewOpen(true)}
                tailored={tailoredHome}
              />
            )}

            {entryView === 'console' && (
              <>
                <UnifiedConsole
                  onTranslate={handleTranslate}
                  onTranslationReceived={handleTranslationReceived}
                  onGeneratePackage={handleGeneratePackage}
                  onAddItemToTracker={handleAddTrackerItem}
                  isLoading={isLoading}
                  onNavigateMode={handleSelectMode}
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
            onHumanReview={() => setIsReviewOpen(true)}
            initialExperience={intakeExperiencePrefill || intakeState.extracted.rawExperience || undefined}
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
          />
        )}

        {currentMode === 'georgia_vault' && (
          <GeorgiaResourceVault key={vaultMountKey} initialCategory={vaultInitialCategory} />
        )}
      </main>

      {/* Saved Sessions Snapshots Modal (Change 6) */}
      <SavedSessionsModal
        isOpen={isSavedSessionsOpen}
        onClose={() => {
          setIsSavedSessionsOpen(false);
          // If a profile was unlocked inside the panel, resume where the person left off
          if (hasProfileToken()) {
            setProfileUnlocked(true);
            setCurrentMode('unified');
            const hasIncompleteIntake =
              intakeState.messages.some((m) => m.sender === 'user') &&
              !intakeState.completed &&
              !currentTranslation &&
              applicationPackages.length === 0;
            setEntryView(hasIncompleteIntake ? 'intake' : 'toolhome');
          } else {
            setProfileUnlocked(false);
          }
        }}
        savedSessions={savedSessions}
        activeSessionId={activeSessionId}
        onSaveCurrentSession={handleSaveCurrentSession}
        onLoadSession={handleLoadSession}
        onNewBlankSession={handleNewBlankSession}
        onDeleteSession={handleDeleteSession}
        onRenameSession={handleRenameSession}
        onDuplicateSession={handleDuplicateSession}
        onWipeSession={() => handleWipeSession(true)}
        currentTranslation={currentTranslation}
        applicationPackages={applicationPackages}
        trackerItems={trackerItems}
        decisionHistory={decisionHistory}
        profilePanel={
          <ProfileSyncPanel
            currentTranslation={currentTranslation}
            applicationPackages={applicationPackages}
            trackerItems={trackerItems}
            decisionHistory={decisionHistory}
            intake={intakeState}
            onLoadProfileWork={handleImportData}
            onLoadIntake={(loadedIntake) => setIntakeState(loadedIntake)}
            showToast={showToast}
          />
        }
      />

      {/* Human Review (Dec 4, 2026): consent-first submission of the
          user's verbatim answers + labeled generated output. */}
      <HumanReviewPanel
        isOpen={isReviewOpen}
        onClose={() => setIsReviewOpen(false)}
        packet={buildHumanReviewPacket(intakeState, currentTranslation)}
        showToast={showToast}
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
        <div style={{ bottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))', right: 'calc(1.25rem + env(safe-area-inset-right, 0px))' }} className="fixed z-50 bg-[#2F4A3E] border border-[#C99A44]/60 text-[#F4EDE1] px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs font-mono animate-in fade-in duration-200">
          <span className="w-2 h-2 rounded-full bg-[#C99A44]"></span>
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Print Stylesheet Clean Header for Direct Printing */}
      <footer style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }} className="border-t border-[#F4EDE1]/15 bg-[#0E1512] py-4 text-center text-xs font-mono text-[#F4EDE1]/60 print:hidden">
        <div className="max-w-7xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
          <span><a href="https://rrr-landing.onrender.com" className="underline decoration-[#C99A44]/50 underline-offset-4 hover:text-[#F4EDE1] transition-colors">RealReentryRegister™</a> • Georgia</span>
          <span className="text-[#C99A44]">Reentry tools, all in one place.</span>
        </div>
      </footer>
    </div>
  );
}
