import type { DetectedNeed, NeedCategory } from './needsTriage';
import type {
  TrackerItem,
  TranslationResult,
  FullApplicationPackage,
  DecisionHistoryEntry,
  SavedSession,
} from '../types';
import { normalizePackage } from './provenance';
import {
  SealedEnvelope,
  deriveKeyFromPin,
  newSaltB64,
  encryptWithKey,
  decryptWithKey,
} from './profileCrypto';

/**
 * The on-device profile (Slice 2 — redesign spec §5 and the on-device
 * half of §6). A needs-and-work record, not an identity dossier.
 *
 * HARD EXCLUSION (spec §5): the profile never contains a Social Security
 * number, a driver's license or state ID number, or a full card/account
 * number. There are no fields for them and no free-text field shaped to
 * invite them. The one free-text value is `preferences.addressedAs` —
 * how the person wants to be addressed, only if they choose to give it.
 *
 * At rest, the profile exists ONLY as a SealedEnvelope in localStorage
 * under PROFILE_STORAGE_KEY — ciphertext, salt, and nonce. Plaintext
 * profile data is never written to localStorage or IndexedDB; every
 * write goes through encryptProfile() below.
 */

export const PROFILE_STORAGE_KEY = 'rrr_profile_v1';

export type ProfileNeedSource = 'assessment' | 'words';
export type ProfileNeedStatus = 'active' | 'addressed';

export interface ProfileNeed {
  category: NeedCategory;
  label: string;
  urgency: number;
  vaultCategory: string;
  /** The exact phrase from the person's own words that matched, when the
   *  need was detected from words. Absent for assessment-tapped needs. */
  signal?: string;
  source: ProfileNeedSource;
  status: ProfileNeedStatus;
  /** ISO timestamp of the last change to this need. */
  lastUpdated: string;
}

export interface ProfileAssessment {
  /** EntryGate choice ids the person tapped (need categories plus
   *  'work' / 'something_else'), in the order they were answered. */
  selectedChoiceIds: string[];
  /** ISO timestamp of the latest answer/edit, or null if never answered. */
  answeredAt: string | null;
}

export interface ProfilePreferences {
  /** How the person wants to be addressed — only if they gave it. */
  addressedAs?: string;
}

/**
 * Work-products section — the Slice 3 slot. Slice 2 creates it empty and
 * never writes inside it. Slice 3 migrates tracker items, the current
 * translation, and application packages into `work` (e.g.
 * work.trackerItems, work.translation, work.packages) WITHOUT changing
 * the envelope format or bumping ProfileData.version: the section is
 * versioned independently (`schemaVersion`) and index-signed so new
 * keys slot in, and readers must tolerate its absence in profiles
 * written before Slice 3 ships.
 */
export interface ProfileWorkSection {
  schemaVersion: 1;
  [key: string]: unknown;
}

export interface ProfileData {
  version: 1;
  createdAt: string;
  updatedAt: string;
  assessment: ProfileAssessment;
  needs: ProfileNeed[];
  preferences: ProfilePreferences;
  work: ProfileWorkSection;
}

/* ------------------------------------------------------------------ */
/* Storage — ciphertext only                                           */
/* ------------------------------------------------------------------ */

export function readStoredEnvelope(): SealedEnvelope | null {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SealedEnvelope;
    if (parsed.v !== 1 || parsed.kdf !== 'argon2id' || !parsed.salt || !parsed.ciphertext) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function hasStoredProfile(): boolean {
  return readStoredEnvelope() !== null;
}

/** Store an envelope verbatim (Slice 4): the kept copy fetched from
 *  the server during a remote open IS this device's stored envelope —
 *  same salt, same ciphertext, already sealed. persistProfile is for
 *  envelopes this device encrypts itself; this is for one that
 *  arrives sealed. */
export function writeStoredEnvelope(envelope: SealedEnvelope): void {
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(envelope));
  } catch {}
}

export function deleteStoredProfile(): void {
  try {
    localStorage.removeItem(PROFILE_STORAGE_KEY);
  } catch {}
}

/** Encrypt the profile under the session key and write the envelope.
 *  This is the ONLY path that writes profile data to storage. */
export async function persistProfile(key: Uint8Array, saltB64: string, profile: ProfileData): Promise<void> {
  const { nonce, ciphertext } = await encryptWithKey(key, JSON.stringify(profile));
  const envelope: SealedEnvelope = { v: 1, kdf: 'argon2id', salt: saltB64, nonce, ciphertext };
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(envelope));
  } catch {}
}

/* ------------------------------------------------------------------ */
/* Create / unlock                                                     */
/* ------------------------------------------------------------------ */

export interface UnlockedProfile {
  profile: ProfileData;
  key: Uint8Array;
  saltB64: string;
}

function emptyProfile(): ProfileData {
  const now = new Date().toISOString();
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    assessment: { selectedChoiceIds: [], answeredAt: null },
    needs: [],
    preferences: {},
    work: { schemaVersion: 1 },
  };
}

/** Create a new profile under a fresh PIN and store it, encrypted. */
export async function createProfile(pin: string, seed?: Partial<ProfileData>): Promise<UnlockedProfile> {
  const saltB64 = await newSaltB64();
  const key = await deriveKeyFromPin(pin, saltB64);
  const profile: ProfileData = { ...emptyProfile(), ...seed, work: { schemaVersion: 1 } };
  await persistProfile(key, saltB64, profile);
  return { profile, key, saltB64 };
}

/** Unlock the stored profile with a PIN. Returns null on a wrong PIN
 *  (decryption fails its MAC check) or when nothing is stored. */
export async function unlockProfile(pin: string): Promise<UnlockedProfile | null> {
  const envelope = readStoredEnvelope();
  if (!envelope) return null;
  const key = await deriveKeyFromPin(pin, envelope.salt);
  try {
    const plaintext = await decryptWithKey(key, envelope);
    const profile = JSON.parse(plaintext) as ProfileData;
    if (profile.version !== 1) return null;
    // Tolerate profiles written before the work section existed.
    if (!profile.work) profile.work = { schemaVersion: 1 };
    return { profile, key, saltB64: envelope.salt };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Merging — assessment answers and triage detections into the profile */
/* ------------------------------------------------------------------ */

const NEED_META: Record<NeedCategory, { label: string; urgency: number; vaultCategory: string }> = {
  housing: { label: 'Housing — somewhere safe to sleep', urgency: 1, vaultCategory: 'Housing & Support' },
  food: { label: 'Food — something to eat today', urgency: 2, vaultCategory: 'Food Assistance' },
  id_documents: { label: 'ID & documents — state ID, birth certificate, Social Security card', urgency: 3, vaultCategory: 'Vital Records & DDS' },
  transportation: { label: 'Transportation — a way to get to work and appointments', urgency: 4, vaultCategory: 'Transit & Mobility' },
  money: { label: 'Money & banking — cash on hand and an account for pay', urgency: 5, vaultCategory: 'Second Chance Banking' },
};

const NEED_CATEGORIES: NeedCategory[] = ['housing', 'food', 'id_documents', 'transportation', 'money'];

/** Record an opening-assessment answer (or edit): the tapped choices are
 *  stored dated, and each tapped basic-need category joins the needs
 *  state as an active, assessment-sourced need. Returns true when the
 *  profile actually changed. */
export function applyAssessmentAnswers(profile: ProfileData, selectedChoiceIds: string[]): boolean {
  const now = new Date().toISOString();
  let changed = false;

  const prev = profile.assessment.selectedChoiceIds;
  if (prev.length !== selectedChoiceIds.length || prev.some((id, i) => id !== selectedChoiceIds[i])) {
    profile.assessment = { selectedChoiceIds: [...selectedChoiceIds], answeredAt: now };
    changed = true;
  }

  for (const id of selectedChoiceIds) {
    if (!NEED_CATEGORIES.includes(id as NeedCategory)) continue;
    const category = id as NeedCategory;
    const existing = profile.needs.find((n) => n.category === category);
    if (!existing) {
      profile.needs.push({
        category,
        ...NEED_META[category],
        source: 'assessment',
        status: 'active',
        lastUpdated: now,
      });
      changed = true;
    } else if (existing.status !== 'active') {
      existing.status = 'active';
      existing.lastUpdated = now;
      changed = true;
    }
  }

  profile.needs.sort((a, b) => a.urgency - b.urgency);
  if (changed) profile.updatedAt = now;
  return changed;
}

/** Merge triage detections (from the person's own words in the console
 *  or the advisor) into the persisted needs state. New categories join
 *  as active needs; a known category picks up a new signal phrase.
 *  Returns true when the profile actually changed. */
export function mergeDetectedNeeds(profile: ProfileData, detected: DetectedNeed[]): boolean {
  if (detected.length === 0) return false;
  const now = new Date().toISOString();
  let changed = false;

  for (const d of detected) {
    const existing = profile.needs.find((n) => n.category === d.category);
    if (!existing) {
      profile.needs.push({
        category: d.category,
        label: d.label,
        urgency: d.urgency,
        vaultCategory: d.vaultCategory,
        signal: d.signal,
        source: 'words',
        status: 'active',
        lastUpdated: now,
      });
      changed = true;
    } else {
      if (existing.status !== 'active') {
        existing.status = 'active';
        existing.lastUpdated = now;
        changed = true;
      }
      if (d.signal && existing.signal !== d.signal) {
        existing.signal = d.signal;
        existing.lastUpdated = now;
        changed = true;
      }
    }
  }

  profile.needs.sort((a, b) => a.urgency - b.urgency);
  if (changed) profile.updatedAt = now;
  return changed;
}

/* ------------------------------------------------------------------ */
/* Work products (Slice 3) — spec §5: tracker items, the current       */
/* translation, application packages, and decision steps live inside   */
/* profile.work, encrypted at rest like the rest of the profile.       */
/* ------------------------------------------------------------------ */

/** The typed view over ProfileWorkSection's index-signed fields.
 *  A field is ABSENT (undefined) until the set exists in the profile —
 *  that distinction is what lets migration tell "never migrated" from
 *  "migrated, currently empty" (an empty array, or a null translation
 *  the person cleared). */
export interface ProfileWorkData {
  trackerItems?: TrackerItem[];
  translation?: TranslationResult | null;
  packages?: FullApplicationPackage[];
  decisionHistory?: DecisionHistoryEntry[];
}

export type ProfileWorkSet = keyof ProfileWorkData;

export const PROFILE_WORK_SETS: ProfileWorkSet[] = [
  'trackerItems',
  'translation',
  'packages',
  'decisionHistory',
];

export function getProfileWork(profile: ProfileData): ProfileWorkData {
  const w = profile.work ?? { schemaVersion: 1 as const };
  return {
    trackerItems: w.trackerItems as TrackerItem[] | undefined,
    translation: w.translation as TranslationResult | null | undefined,
    packages: w.packages as FullApplicationPackage[] | undefined,
    decisionHistory: w.decisionHistory as DecisionHistoryEntry[] | undefined,
  };
}

/** Write work sets into the profile (in memory; persist via
 *  persistProfile). Only the sets named in `patch` are touched. */
export function setProfileWork(profile: ProfileData, patch: Partial<ProfileWorkData>): void {
  if (!profile.work) profile.work = { schemaVersion: 1 };
  for (const set of PROFILE_WORK_SETS) {
    if (Object.prototype.hasOwnProperty.call(patch, set)) {
      profile.work[set] = patch[set];
    }
  }
}

/** The legacy plaintext localStorage keys the tools used before the
 *  profile existed (and still use whenever no profile is active). */
export const LEGACY_WORK_KEYS: Record<ProfileWorkSet, string> = {
  trackerItems: 'rrr_tracker_items',
  translation: 'rrr_last_translation',
  packages: 'rrr_application_packages',
  decisionHistory: 'rrr_decision_history',
};

export interface WorkMigrationResult {
  /** Sets copied from legacy plaintext into the profile in this pass. */
  migrated: ProfileWorkSet[];
}

function parseLegacySet<T>(raw: string | null): T | undefined {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/**
 * Copy legacy plaintext work data into the profile, per set, in memory.
 *
 * A set migrates only when the profile does not already hold that set:
 * once a set lives in the profile, the profile is its home, and a
 * plaintext copy that appears later was written by a no-profile visit —
 * deleting or overwriting from it could destroy newer work, so it is
 * left exactly as the no-profile tools left it. Unparseable legacy data
 * is likewise left untouched rather than deleted.
 *
 * This function does NOT persist or delete anything; the caller
 * persists the encrypted profile FIRST and only then removes the
 * migrated sets' legacy keys (see migrateLegacyWorkIntoProfile), so a
 * failed write can never strand the only copy.
 */
export function migrateLegacyWork(profile: ProfileData): WorkMigrationResult {
  const migrated: ProfileWorkSet[] = [];
  const held = getProfileWork(profile);
  const patch: Partial<ProfileWorkData> = {};
  const read = (set: ProfileWorkSet): string | null => {
    try {
      return localStorage.getItem(LEGACY_WORK_KEYS[set]);
    } catch {
      return null;
    }
  };

  if (held.trackerItems === undefined) {
    const items = parseLegacySet<TrackerItem[]>(read('trackerItems'));
    if (Array.isArray(items)) {
      patch.trackerItems = items;
      migrated.push('trackerItems');
    }
  }
  if (held.translation === undefined) {
    const raw = read('translation');
    // The translation key is REMOVED (not emptied) when no translation
    // exists, so a present key means a real translation. A key holding
    // JSON null is treated as "no set" and left in place.
    const translation = parseLegacySet<TranslationResult>(raw);
    if (raw !== null && translation && typeof translation === 'object') {
      patch.translation = translation;
      migrated.push('translation');
    }
  }
  if (held.packages === undefined) {
    const pkgs = parseLegacySet<unknown[]>(read('packages'));
    if (Array.isArray(pkgs)) {
      // Same normalization App applies when it loads the legacy key, so
      // pre-provenance packages keep working after migration.
      patch.packages = pkgs.map(normalizePackage);
      migrated.push('packages');
    }
  }
  if (held.decisionHistory === undefined) {
    const history = parseLegacySet<DecisionHistoryEntry[]>(read('decisionHistory'));
    if (Array.isArray(history)) {
      patch.decisionHistory = history;
      migrated.push('decisionHistory');
    }
  }

  if (migrated.length > 0) {
    setProfileWork(profile, patch);
    profile.updatedAt = new Date().toISOString();
  }
  return { migrated };
}

/**
 * The full migration App runs the moment a profile becomes active
 * (creation or unlock): copy legacy work into the profile, persist the
 * encrypted profile, and only then remove the migrated sets' plaintext
 * legacy keys — leaving readable copies behind would defeat the
 * encryption the profile exists for.
 */
export async function migrateLegacyWorkIntoProfile(
  key: Uint8Array,
  saltB64: string,
  profile: ProfileData,
): Promise<WorkMigrationResult> {
  const result = migrateLegacyWork(profile);
  if (result.migrated.length > 0) {
    await persistProfile(key, saltB64, profile);
    for (const set of result.migrated) {
      try {
        localStorage.removeItem(LEGACY_WORK_KEYS[set]);
      } catch {}
    }
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Lock support (Slice 3 lock fix)                                     */
/*                                                                     */
/* Locking must fully CLOSE the profile. Slice 2's lock dropped the    */
/* key and the decrypted profile, but the tools' work state stayed in  */
/* App memory — and the legacy plaintext persist effects, which run    */
/* whenever no profile is active, then wrote that in-memory work back  */
/* to the plaintext legacy keys. A lock followed by closing the page   */
/* therefore re-created readable plaintext copies of work that had     */
/* been migrated into the encrypted profile, on exactly the shared /   */
/* borrowed device the sealed design exists for.                       */
/*                                                                     */
/* The fix has three shared pieces, so App and the smoke test run the  */
/* same code: freshWorkState() (the exact no-profile work state a      */
/* lock resets to), LegacyPersistGate (one-shot suppression of the     */
/* persist effects' lock-transition run), and persistLegacyWorkSet()   */
/* (the single legacy plaintext write for a work set).                 */
/* ------------------------------------------------------------------ */

/** The tracker items a first-ever visit starts with — the tracker's
 *  fresh state when no saved key exists. One source of truth, shared
 *  by App's state initializer and by the lock reset, so "fresh" means
 *  the same thing in both places by construction. */
export function freshTrackerItems(): TrackerItem[] {
  const now = new Date().toISOString();
  return [
    {
      id: 'track-seed-1',
      company: 'Grady Health System',
      role: 'Facilities Logistics Specialist',
      stage: 'STAGE 1: RESEARCH & TARGETING',
      corridor: 'Atlanta Metro',
      notes: 'Reviewed Fair-Chance hiring policy. Verified Ban-the-Box and institutional background clearance guidelines.',
      nextImmediateAction: 'Submit tailored resume via Grady Health careers portal and connect with facilities recruiter.',
      fairChancePolicyNotes: 'Verified Second-Chance & Fair-Chance health system. Evaluates case-by-case.',
      wageTarget: '$20 – $24/hr + Benefits',
      priority: 'high',
      dateAdded: now,
      dateUpdated: now,
      status: 'active',
    },
    {
      id: 'track-seed-2',
      company: 'IBEW Local 613 (Atlanta Electrical JATC)',
      role: 'Inside Wireman Apprentice',
      stage: 'STAGE 2: APPLICATION & OUTREACH',
      corridor: 'Atlanta Metro',
      notes: 'Earn-while-you-learn union apprenticeship. Zero tuition debt track.',
      nextImmediateAction: 'Request high school algebra transcripts and deliver intake packet in person to Local 613 JATC.',
      fairChancePolicyNotes: 'Union apprenticeship with open interview scoring. Values mechanical aptitude.',
      wageTarget: '$18.50/hr start -> $36+/hr Journeyman scale',
      priority: 'high',
      dateAdded: now,
      dateUpdated: now,
      status: 'active',
    },
  ];
}

/** The complete fresh work state: what the tools hold on a first-ever
 *  visit with nothing saved, and what a lock resets App to. The field
 *  names match ProfileWorkSet so state and storage code share them. */
export interface FreshWorkState {
  trackerItems: TrackerItem[];
  translation: TranslationResult | null;
  packages: FullApplicationPackage[];
  decisionHistory: DecisionHistoryEntry[];
}

export function freshWorkState(): FreshWorkState {
  return {
    trackerItems: freshTrackerItems(),
    translation: null,
    packages: [],
    decisionHistory: [],
  };
}

/** What a legacy plaintext persist effect writes: one of the four work
 *  sets, or the session-snapshot list ('sessions', Slice 3 session
 *  fix — the snapshot list has its own persist effect and its own
 *  legacy key, so it gets its own gate token). */
export type LegacyPersistTarget = ProfileWorkSet | 'sessions';

/**
 * One-shot gate over the legacy plaintext persist effects.
 *
 * The persist effects re-run on the very render that locks the profile
 * (their `profile` dependency changes), with no profile active — left
 * alone, that run is the spill: it writes whatever the work state still
 * holds to the plaintext legacy keys. Locking arms the gate BEFORE the
 * state changes; each effect consumes its target's token in place of
 * writing, exactly once. Every later run — the person's own post-lock
 * work in the no-profile state — finds no token and writes normally,
 * so post-lock session data persists as ordinary legacy data, exactly
 * as the brief requires. A gate that was never armed consumes nothing.
 *
 * The sessions effect is gated the same way (Slice 3 session fix): the
 * lock also resets the visible snapshot list to the legacy list, and
 * the lock transition itself must not write the sessions key at all —
 * the key may not even exist, and a lock creates nothing.
 */
export class LegacyPersistGate {
  private armed = new Set<LegacyPersistTarget>();

  /** Arm every target — the four work sets and the sessions list.
   *  Called by the lock handler before it changes any state, so the
   *  tokens are in place before the effects run. */
  armAll(): void {
    for (const set of PROFILE_WORK_SETS) this.armed.add(set);
    this.armed.add('sessions');
  }

  /** Arm only the sessions token. Called by the start-over handler:
   *  deleting the profile also resets the visible snapshot list to the
   *  legacy list, and that transition must not write the sessions key
   *  either. The four work sets are deliberately NOT armed there —
   *  start-over's effect on them is pre-existing behavior this fix
   *  does not touch. */
  armSessions(): void {
    this.armed.add('sessions');
  }

  /** True exactly once per armed target: this write is the
   *  lock-transition write and must be skipped. Consumes the token
   *  either way it is answered for an armed target; an unarmed target
   *  is never consumed. */
  consume(target: LegacyPersistTarget): boolean {
    const wasArmed = this.armed.has(target);
    this.armed.delete(target);
    return wasArmed;
  }
}

/**
 * The legacy plaintext write for one work set — exactly the behavior
 * the tools have always had with no profile active: the translation
 * key is REMOVED when there is no translation, and every other set is
 * written as JSON (empty arrays included). App's persist effects call
 * this and nothing else, so the write the smoke test exercises is the
 * write the app performs.
 */
export function persistLegacyWorkSet(set: ProfileWorkSet, value: unknown): void {
  try {
    if (set === 'translation' && (value === null || value === undefined)) {
      localStorage.removeItem(LEGACY_WORK_KEYS[set]);
    } else {
      localStorage.setItem(LEGACY_WORK_KEYS[set], JSON.stringify(value));
    }
  } catch {}
}

/* ------------------------------------------------------------------ */
/* Session snapshots (Slice 3 session fix) — spec §6                   */
/*                                                                     */
/* "Saved on this device" snapshots (SavedSession) snapshot the four   */
/* work sets. Before this fix they lived ONLY in the plaintext legacy  */
/* key rrr_saved_sessions, written unconditionally — so while a        */
/* profile was unlocked, one tap on "Save session" wrote the sealed    */
/* profile's work back out in readable form, through a different door  */
/* than the one the lock fix closed.                                   */
/*                                                                     */
/* Now the store follows the mode:                                     */
/*  - No profile active: snapshots live in the legacy plaintext key,   */
/*    exactly as they always have (readLegacySessions is the read,     */
/*    persistLegacySessions the one write).                            */
/*  - Profile active: snapshots live inside the profile, at            */
/*    work.sessions, encrypted at rest like everything else in the     */
/*    profile (getProfileSessions / setProfileSessions). The legacy    */
/*    key is never written while a profile is active, and the two      */
/*    lists are never merged: the panel shows the profile's snapshots  */
/*    only. Legacy snapshots stay in their key, untouched, and are     */
/*    listed again once no profile is active. They are never loaded    */
/*    into an unlocked profile either — while a profile is active      */
/*    they are simply not presented, so no load path exists that       */
/*    could carry readable snapshots into the sealed session and       */
/*    re-save them out.                                                */
/*                                                                     */
/* Sessions are deliberately NOT a ProfileWorkSet: the four work sets  */
/* migrate out of their legacy keys when a profile activates, but      */
/* legacy snapshots must NOT migrate — the plaintext list is the       */
/* no-profile mode's own list, and it stays where it is. The work      */
/* section's index-signed schema absorbs the new `sessions` key        */
/* without an envelope or version change, exactly as Slice 2's schema  */
/* note established.                                                   */
/* ------------------------------------------------------------------ */

export const LEGACY_SESSIONS_KEY = 'rrr_saved_sessions';

/** The legacy plaintext read for the snapshot list — the App state
 *  initializer's pre-redesign behavior: the parsed array, or [] when
 *  the key is absent or unparseable. */
export function readLegacySessions(): SavedSession[] {
  try {
    const saved = localStorage.getItem(LEGACY_SESSIONS_KEY);
    return saved ? (JSON.parse(saved) as SavedSession[]) : [];
  } catch {
    return [];
  }
}

/** The legacy plaintext write for the snapshot list — exactly the
 *  pre-redesign behavior with no profile active. App's persist effect
 *  calls this and nothing else, so the write the smoke test exercises
 *  is the write the app performs. */
export function persistLegacySessions(sessions: SavedSession[]): void {
  try {
    localStorage.setItem(LEGACY_SESSIONS_KEY, JSON.stringify(sessions));
  } catch {}
}

/** The profile's own snapshot list — [] until the first snapshot is
 *  saved while the profile is active. */
export function getProfileSessions(profile: ProfileData): SavedSession[] {
  const sessions = profile.work?.sessions;
  return Array.isArray(sessions) ? (sessions as SavedSession[]) : [];
}

/** Write the snapshot list into the profile (in memory; persist via
 *  persistProfile). */
export function setProfileSessions(profile: ProfileData, sessions: SavedSession[]): void {
  if (!profile.work) profile.work = { schemaVersion: 1 };
  profile.work.sessions = sessions;
}

/** Mark a need addressed (or hand it back to active) from the tailored
 *  home or the profile view. Returns true when the profile changed. */
export function setNeedStatus(
  profile: ProfileData,
  category: NeedCategory,
  status: ProfileNeedStatus,
): boolean {
  const need = profile.needs.find((n) => n.category === category);
  if (!need || need.status === status) return false;
  need.status = status;
  need.lastUpdated = new Date().toISOString();
  profile.updatedAt = need.lastUpdated;
  return true;
}

/** The active profile needs in the DetectedNeed shape the advisor and
 *  vault-context builders already consume, so the persisted state feeds
 *  the same triage block as fresh detections. */
export function profileNeedsAsDetected(profile: ProfileData): DetectedNeed[] {
  return profile.needs
    .filter((n) => n.status === 'active')
    .map((n) => ({
      category: n.category,
      label: n.label,
      urgency: n.urgency,
      vaultCategory: n.vaultCategory,
      signal: n.signal ?? '',
    }))
    .sort((a, b) => a.urgency - b.urgency);
}
