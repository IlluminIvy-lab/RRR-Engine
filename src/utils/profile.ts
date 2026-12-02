import type { DetectedNeed, NeedCategory } from './needsTriage';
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
