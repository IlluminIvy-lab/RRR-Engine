import type { ProfileData } from './profile';
import { persistProfile } from './profile';
import {
  SealedEnvelope,
  deriveKeyFromPin,
  encryptWithKey,
  decryptWithKey,
} from './profileCrypto';

/**
 * Sealed-profile sync (Slice 4 — redesign spec §6, sync layer).
 *
 * A profile can be kept on the server so the same profile opens on
 * another device. The server holds a sealed copy it cannot read: the
 * Slice 2 envelope, addressed by a profile name (the "handle") the
 * person chose. The PIN and the key derived from it never leave the
 * device — opening the kept copy on a new device means typing the
 * profile name and the PIN there, and the unlocking happens on that
 * device, exactly like a local unlock. There is no account, no email,
 * and no recovery: a forgotten PIN loses the profile on every device.
 *
 * Sync is OPT-IN per profile and OFF by default. A profile with sync
 * off never touches the server — nothing in this module runs for it.
 *
 * What the server can see (the spec's named metadata, nothing more):
 * the profile name, that a copy exists under it, the sealed copy's
 * size, and when it was last updated. The local record this module
 * keeps (SYNC_STORAGE_KEY) holds only the same class of facts for
 * this device: the profile name, the server version this device last
 * saw, and when it last synced. No profile content, ever.
 *
 * Conflict rule (the research memo's open sync-over-ciphertext gap,
 * closed simply for v1): every server write is version-checked. A
 * write based on a stale version is rejected; the client fetches the
 * newest copy, decrypts it locally, merges (mergeProfiles below —
 * needs merge per need, newest answers win, work products are
 * last-write-wins), saves the merge, and writes it back at the
 * current version. The person is told plainly when their copy was
 * behind: "This profile was updated on another device. The newest
 * copy is shown."
 */

export const SYNC_STORAGE_KEY = 'rrr_profile_sync_v1';

/** The user-facing sentence shown when a sync conflict is resolved. */
export const SYNC_CONFLICT_MESSAGE =
  'This profile was updated on another device. The newest copy is shown.';

export interface ProfileSyncSettings {
  /** The profile name, as the person typed it. */
  handle: string;
  /** The server version this device last wrote or read. */
  serverVersion: number;
  /** ISO timestamp of the last successful push or fetch, or null. */
  lastSyncedAt: string | null;
}

/* ------------------------------------------------------------------ */
/* Local settings — handle + version only, never content               */
/* ------------------------------------------------------------------ */

export function readSyncSettings(): ProfileSyncSettings | null {
  try {
    const raw = localStorage.getItem(SYNC_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProfileSyncSettings;
    if (!parsed.handle || typeof parsed.serverVersion !== 'number') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeSyncSettings(settings: ProfileSyncSettings): void {
  try {
    localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(settings));
  } catch {}
}

export function clearSyncSettings(): void {
  try {
    localStorage.removeItem(SYNC_STORAGE_KEY);
  } catch {}
}

export function syncEnabled(): boolean {
  return readSyncSettings() !== null;
}

/* ------------------------------------------------------------------ */
/* Server API                                                          */
/* ------------------------------------------------------------------ */

/** Same-origin by default. The smoke test points this at its test
 *  server instance; production never changes it. */
let apiBase = '';
export function setSyncApiBase(base: string): void {
  apiBase = base.replace(/\/$/, '');
}

interface ServerRecord {
  handle: string;
  envelope: SealedEnvelope;
  version: number;
  updatedAt: string;
}

async function apiCreate(handle: string, envelope: SealedEnvelope): Promise<'created' | 'exists' | 'failed'> {
  try {
    const res = await fetch(`${apiBase}/api/profile-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle, envelope }),
    });
    if (res.status === 201) return 'created';
    if (res.status === 409) return 'exists';
    return 'failed';
  } catch {
    return 'failed';
  }
}

async function apiFetch(handle: string): Promise<ServerRecord | 'missing' | 'failed'> {
  try {
    const res = await fetch(`${apiBase}/api/profile-sync/${encodeURIComponent(handle)}`);
    if (res.status === 200) return (await res.json()) as ServerRecord;
    if (res.status === 404) return 'missing';
    return 'failed';
  } catch {
    return 'failed';
  }
}

async function apiUpdate(
  handle: string,
  envelope: SealedEnvelope,
  baseVersion: number,
): Promise<{ version: number } | 'missing' | 'stale' | 'failed'> {
  try {
    const res = await fetch(`${apiBase}/api/profile-sync/${encodeURIComponent(handle)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ envelope, baseVersion }),
    });
    if (res.status === 200) {
      const body = (await res.json()) as { version: number };
      return { version: body.version };
    }
    if (res.status === 404) return 'missing';
    if (res.status === 409) return 'stale';
    return 'failed';
  } catch {
    return 'failed';
  }
}

async function apiDelete(handle: string): Promise<boolean> {
  try {
    const res = await fetch(`${apiBase}/api/profile-sync/${encodeURIComponent(handle)}`, {
      method: 'DELETE',
    });
    return res.status === 200 || res.status === 404;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Envelopes                                                           */
/* ------------------------------------------------------------------ */

/** Encrypt a profile into the envelope the server stores — the same
 *  envelope persistProfile writes to this device's local storage. */
export async function buildEnvelope(
  key: Uint8Array,
  saltB64: string,
  profile: ProfileData,
): Promise<SealedEnvelope> {
  const { nonce, ciphertext } = await encryptWithKey(key, JSON.stringify(profile));
  return { v: 1, kdf: 'argon2id', salt: saltB64, nonce, ciphertext };
}

async function decryptEnvelope(key: Uint8Array, envelope: SealedEnvelope): Promise<ProfileData | null> {
  try {
    const plaintext = await decryptWithKey(key, envelope);
    const profile = JSON.parse(plaintext) as ProfileData;
    if (profile.version !== 1) return null;
    if (!profile.work) profile.work = { schemaVersion: 1 };
    return profile;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* The merge (conflict rule — see the header)                          */
/* ------------------------------------------------------------------ */

/**
 * Merge the server's newest copy with this device's copy after a
 * stale write. Per-part rules, chosen so nothing silently vanishes:
 *  - Needs: union by category. When both copies hold a category, the
 *    one with the later lastUpdated wins — the same per-need
 *    timestamps the profile already keeps.
 *  - Assessment answers: the copy with the later answeredAt wins
 *    (never answered loses to answered).
 *  - "What the tools call you": this device's value when set, else
 *    the server copy's.
 *  - Work products and session snapshots: LAST-WRITE-WINS — this
 *    device's sets replace the server copy's wholesale. v1 keeps no
 *    per-set timestamps to merge by, and inventing one here would be
 *    worse than an honest rule.
 *  - createdAt: the earlier of the two. updatedAt: now.
 */
export function mergeProfiles(serverProfile: ProfileData, localProfile: ProfileData): ProfileData {
  const now = new Date().toISOString();

  const needsByCategory = new Map<string, ProfileData['needs'][number]>();
  for (const need of serverProfile.needs) needsByCategory.set(need.category, need);
  for (const need of localProfile.needs) {
    const held = needsByCategory.get(need.category);
    if (!held || need.lastUpdated >= held.lastUpdated) needsByCategory.set(need.category, need);
  }
  const needs = [...needsByCategory.values()].sort((a, b) => a.urgency - b.urgency);

  const serverAnswered = serverProfile.assessment.answeredAt;
  const localAnswered = localProfile.assessment.answeredAt;
  const assessment =
    (localAnswered ?? '') >= (serverAnswered ?? '') ? localProfile.assessment : serverProfile.assessment;

  return {
    version: 1,
    createdAt:
      serverProfile.createdAt < localProfile.createdAt ? serverProfile.createdAt : localProfile.createdAt,
    updatedAt: now,
    assessment,
    needs,
    preferences: {
      addressedAs: localProfile.preferences.addressedAs ?? serverProfile.preferences.addressedAs,
    },
    work: localProfile.work ?? { schemaVersion: 1 },
  };
}

/* ------------------------------------------------------------------ */
/* Turn sync on / off                                                  */
/* ------------------------------------------------------------------ */

export type EnableSyncResult = 'ok' | 'handle-taken' | 'unreachable';

/** First push: create the server record for this profile and record
 *  the settings locally. The profile itself is unchanged. */
export async function enableSync(
  handle: string,
  key: Uint8Array,
  saltB64: string,
  profile: ProfileData,
): Promise<EnableSyncResult> {
  const envelope = await buildEnvelope(key, saltB64, profile);
  const result = await apiCreate(handle.trim(), envelope);
  if (result === 'exists') return 'handle-taken';
  if (result === 'failed') return 'unreachable';
  writeSyncSettings({ handle: handle.trim(), serverVersion: 1, lastSyncedAt: new Date().toISOString() });
  return 'ok';
}

export type DisableSyncResult = 'deleted' | 'copy-left';

/** Stop syncing: this device forgets the settings either way (so no
 *  further copies are ever pushed from it), and the kept copy is
 *  deleted when the server can be reached. 'copy-left' means the
 *  delete did not land — the copy is still on the server, and the
 *  person is told so rather than told it is gone. */
export async function disableSync(): Promise<DisableSyncResult> {
  const settings = readSyncSettings();
  clearSyncSettings();
  if (!settings) return 'deleted';
  const deleted = await apiDelete(settings.handle);
  return deleted ? 'deleted' : 'copy-left';
}

/** Delete the kept copy without touching local settings — the
 *  start-over and privacy-wipe path, where the whole profile is
 *  being destroyed. Best-effort, like disableSync. */
export async function deleteKeptCopy(): Promise<void> {
  const settings = readSyncSettings();
  if (settings) await apiDelete(settings.handle);
  clearSyncSettings();
}

/* ------------------------------------------------------------------ */
/* Steady-state push (called after every encrypted local save)         */
/* ------------------------------------------------------------------ */

export type PushResult =
  | { status: 'off' }
  | { status: 'pushed' }
  | { status: 'merged'; profile: ProfileData }
  | { status: 'failed' };

/**
 * Push the current profile to the server, version-checked. On a stale
 * rejection the newest copy is fetched, decrypted with the session
 * key (every device shares the profile's salt, so the session key
 * opens it), merged, saved locally, and written back — see the
 * header for the rule. Two attempts at the merge write at most; a
 * further race reports 'failed' and the next local save retries.
 */
export async function pushProfile(
  key: Uint8Array,
  saltB64: string,
  profile: ProfileData,
): Promise<PushResult> {
  const settings = readSyncSettings();
  if (!settings) return { status: 'off' };

  let envelope = await buildEnvelope(key, saltB64, profile);
  let result = await apiUpdate(settings.handle, envelope, settings.serverVersion);

  if (result === 'missing') {
    // The kept copy is gone (deleted from another device, or the
    // first create never landed). Put it back under the same name.
    const created = await apiCreate(settings.handle, envelope);
    if (created === 'created') {
      writeSyncSettings({ ...settings, serverVersion: 1, lastSyncedAt: new Date().toISOString() });
      return { status: 'pushed' };
    }
    if (created === 'failed') return { status: 'failed' };
    result = 'stale'; // 'exists' — a copy is there after all; merge against it.
  }

  if (result !== 'stale') {
    if (result === 'failed') return { status: 'failed' };
    writeSyncSettings({ ...settings, serverVersion: result.version, lastSyncedAt: new Date().toISOString() });
    return { status: 'pushed' };
  }

  // Stale: this device's copy was behind. Fetch, decrypt, merge,
  // save the merge here, and write it back at the current version.
  for (let attempt = 0; attempt < 2; attempt++) {
    const record = await apiFetch(settings.handle);
    if (record === 'failed' || record === 'missing') return { status: 'failed' };
    const serverProfile = await decryptEnvelope(key, record.envelope);
    if (!serverProfile) return { status: 'failed' };
    const merged = mergeProfiles(serverProfile, profile);
    await persistProfile(key, saltB64, merged);
    envelope = await buildEnvelope(key, saltB64, merged);
    const writeBack = await apiUpdate(settings.handle, envelope, record.version);
    if (writeBack === 'failed') return { status: 'failed' };
    if (writeBack === 'stale') continue;
    if (writeBack === 'missing') return { status: 'failed' };
    writeSyncSettings({
      ...settings,
      serverVersion: writeBack.version,
      lastSyncedAt: new Date().toISOString(),
    });
    return { status: 'merged', profile: merged };
  }
  return { status: 'failed' };
}

/* ------------------------------------------------------------------ */
/* Opening the kept copy (a new device, or a newer-copy check)         */
/* ------------------------------------------------------------------ */

export type FetchRemoteResult =
  | {
      status: 'ok';
      profile: ProfileData;
      key: Uint8Array;
      saltB64: string;
      envelope: SealedEnvelope;
      serverVersion: number;
      serverUpdatedAt: string;
    }
  | { status: 'not-found' }
  | { status: 'wrong-pin' }
  | { status: 'unreachable' };

/**
 * Fetch the kept copy under a profile name and unlock it with a PIN,
 * entirely on this device: the PIN derives the key from the fetched
 * envelope's salt, and the MAC check is the wrong-PIN detector — the
 * same rule as a local unlock. Used by the new-device open flow and
 * by the unlock-time newer-copy check.
 */
export async function fetchRemoteProfile(handle: string, pin: string): Promise<FetchRemoteResult> {
  const record = await apiFetch(handle.trim());
  if (record === 'missing') return { status: 'not-found' };
  if (record === 'failed') return { status: 'unreachable' };
  const key = await deriveKeyFromPin(pin, record.envelope.salt);
  const profile = await decryptEnvelope(key, record.envelope);
  if (!profile) return { status: 'wrong-pin' };
  return {
    status: 'ok',
    profile,
    key,
    saltB64: record.envelope.salt,
    envelope: record.envelope,
    serverVersion: record.version,
    serverUpdatedAt: record.updatedAt,
  };
}
