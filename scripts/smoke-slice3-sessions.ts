/**
 * Slice 3 session-fix functional smoke test — run with:
 *   npx tsx scripts/smoke-slice3-sessions.ts
 *
 * Proves the last plaintext path is closed, headlessly, driving the
 * same utils/profile functions App calls, in the same order App calls
 * them:
 *   1. No-profile path unchanged: persistLegacySessions writes
 *      rrr_saved_sessions as plaintext JSON (the legacy contract) and
 *      readLegacySessions reads it back.
 *   2. Profile creation + work migration does NOT touch the legacy
 *      sessions key, byte for byte — snapshots deliberately do not
 *      migrate, and the new profile's own snapshot list starts empty.
 *   3. Profile active → "Save session" (App's flow: the snapshot joins
 *      the visible list, then the sync effect mirrors it into
 *      profile.work.sessions and re-encrypts): the legacy key is
 *      byte-identical, no storage value outside the ciphertext carries
 *      a snapshot marker, the decoded ciphertext carries none either,
 *      and the decrypted profile holds the snapshot whole.
 *   4. LOCK, App's exact sequence: arm the gate (which arms the
 *      'sessions' token too), wipe the key, drop the profile, reset
 *      the visible list to readLegacySessions(), run the sessions
 *      persist effect. Assert: the legacy key is still byte-identical,
 *      the visible list is the legacy list only (the profile's
 *      snapshot is NOT in it), and no plaintext value anywhere carries
 *      a profile-snapshot marker.
 *   5. Unlock with the PIN: the visible list is the profile's list
 *      again, and the snapshot's four work sets are intact — it
 *      restores exactly as a legacy snapshot does.
 *   6. No-profile save after the lock: the gate token is spent, so a
 *      new legacy snapshot persists to the legacy key exactly as
 *      before — and the stored ciphertext is untouched by all of it.
 *   7. Privacy wipe semantics: deleteStoredProfile destroys the
 *      profile and the snapshots inside it; the legacy sessions key
 *      survives with its content, exactly as it always has.
 *
 * Exits non-zero on the first failed assertion.
 */

/* Minimal localStorage shim (profile.ts talks to the global). */
class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
  entries(): [string, string][] {
    return [...this.map.entries()];
  }
}
(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
const storage = (globalThis as unknown as { localStorage: MemoryStorage }).localStorage;

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main() {
  const profile = await import('../src/utils/profile');
  const crypto = await import('../src/utils/profileCrypto');
  const {
    PROFILE_STORAGE_KEY,
    LEGACY_SESSIONS_KEY,
    LEGACY_WORK_KEYS,
    createProfile,
    unlockProfile,
    persistProfile,
    deleteStoredProfile,
    hasStoredProfile,
    migrateLegacyWorkIntoProfile,
    readLegacySessions,
    persistLegacySessions,
    getProfileSessions,
    setProfileSessions,
    LegacyPersistGate,
  } = profile;
  const { wipeKey } = crypto;
  type SavedSession = import('../src/types').SavedSession;

  const now = new Date().toISOString();
  /** Markers that exist ONLY inside the profile's snapshot. */
  const SEALED = {
    sessionName: 'SEALED SESSION QZ-6102',
    company: 'SEALED Employer QZ-6101',
    note: 'SEALED-NOTE-6103',
    title: 'SEALED TITLE QZ-6104',
  };
  /** Markers that exist ONLY in the legacy plaintext snapshot. */
  const LEGACY = {
    sessionName: 'LEGACY SESSION QZ-6202',
    company: 'LEGACY Employer QZ-6201',
  };
  const NEW_LEGACY_NAME = 'POSTLOCK LEGACY SESSION QZ-6203';

  const makeSnapshot = (id: string, name: string, company: string, note: string, title: string): SavedSession =>
    ({
      id,
      name,
      createdAt: now,
      updatedAt: now,
      currentTranslation: {
        commercialTitle: title,
        competencies: { hardSkills: ['smoke skill'], softSkills: [] },
        resumeBullets: [`${note} bullet`],
        rawExperience: 'smoke raw experience',
        timestamp: now,
      },
      applicationPackages: [],
      trackerItems: [
        {
          id: `${id}-track`,
          company,
          role: 'Smoke Role',
          stage: 'STAGE 1: RESEARCH & TARGETING',
          corridor: 'Atlanta Metro',
          notes: note,
          nextImmediateAction: 'Smoke next step',
          priority: 'high',
          dateAdded: now,
          dateUpdated: now,
          status: 'active',
        },
      ],
      decisionHistory: [],
    }) as unknown as SavedSession;

  const legacySnapshot = makeSnapshot('legacy-session-1', LEGACY.sessionName, LEGACY.company, 'legacy note', 'Legacy Title');
  const sealedSnapshot = makeSnapshot('profile-session-1', SEALED.sessionName, SEALED.company, SEALED.note, SEALED.title);

  /** The sessions persist effect, exactly as App runs it with no
   *  profile active: the gate consumes an armed token in place of the
   *  write. */
  const gate = new LegacyPersistGate();
  const runSessionsPersistEffect = (list: SavedSession[]) => {
    if (gate.consume('sessions')) return;
    persistLegacySessions(list);
  };

  /** The session sync effect, exactly as App runs it with a profile
   *  active: mirror the visible list into profile.work.sessions and
   *  re-encrypt when it differs. */
  const runSessionsSyncEffect = async (
    prof: import('../src/utils/profile').ProfileData,
    key: Uint8Array,
    saltB64: string,
    list: SavedSession[],
  ) => {
    if (JSON.stringify(getProfileSessions(prof)) === JSON.stringify(list)) return;
    setProfileSessions(prof, list);
    await persistProfile(key, saltB64, prof);
  };

  const noSealedMarkersInPlaintext = () =>
    storage
      .entries()
      .filter(([k]) => k !== PROFILE_STORAGE_KEY)
      .every(([, v]) => Object.values(SEALED).every((m) => !v.includes(m)));

  console.log('— 1. No-profile path: legacy sessions behavior unchanged —');
  persistLegacySessions([legacySnapshot]);
  const legacyRawV1 = storage.getItem(LEGACY_SESSIONS_KEY);
  check('legacy key written as plaintext JSON', typeof legacyRawV1 === 'string' && legacyRawV1.includes(LEGACY.company));
  check('readLegacySessions reads it back', readLegacySessions()[0]?.name === LEGACY.sessionName);
  // Seed legacy work too, so creation runs the full Slice 3 migration.
  storage.setItem(LEGACY_WORK_KEYS.trackerItems, JSON.stringify(sealedSnapshot.trackerItems));

  console.log('— 2. Create profile: sessions key untouched, snapshots do not migrate —');
  const created = await createProfile('654321');
  const migration = await migrateLegacyWorkIntoProfile(created.key, created.saltB64, created.profile);
  check('work migration ran (tracker set)', migration.migrated.includes('trackerItems'));
  check(
    'legacy sessions key byte-identical after create + migrate',
    storage.getItem(LEGACY_SESSIONS_KEY) === legacyRawV1,
  );
  check('the new profile’s snapshot list starts empty', getProfileSessions(created.profile).length === 0);
  // App state on activation: the visible list becomes the profile's own.
  let visibleList: SavedSession[] = getProfileSessions(created.profile);
  check('visible list after activation is the profile’s (empty) list', visibleList.length === 0);

  console.log('— 3. Profile active → Save session lands inside the profile only —');
  // handleSaveCurrentSession: the snapshot joins the visible list…
  visibleList = [sealedSnapshot, ...visibleList];
  // …then the sync effect mirrors it into the profile, encrypted.
  await runSessionsSyncEffect(created.profile, created.key, created.saltB64, visibleList);
  check(
    'legacy sessions key STILL byte-identical (no snapshot write touched it)',
    storage.getItem(LEGACY_SESSIONS_KEY) === legacyRawV1,
  );
  check('no sealed marker in any plaintext value', noSealedMarkersInPlaintext());
  const decodedCipher = Buffer.from(
    JSON.parse(storage.getItem(PROFILE_STORAGE_KEY) ?? '{}').ciphertext ?? '',
    'base64',
  ).toString('latin1');
  check(
    'no sealed marker readable in the decoded ciphertext',
    Object.values(SEALED).every((m) => !decodedCipher.includes(m)),
  );
  const heldSessions = getProfileSessions(created.profile);
  check('the profile holds the snapshot', heldSessions.length === 1 && heldSessions[0]?.name === SEALED.sessionName);
  check('the snapshot’s tracker work is whole', heldSessions[0]?.trackerItems[0]?.company === SEALED.company);
  const envelopeAfterSave = storage.getItem(PROFILE_STORAGE_KEY);

  console.log('— 4. LOCK: profile snapshots stay inside the ciphertext —');
  gate.armAll();
  wipeKey(created.key);
  check('key material zeroed by the wipe', created.key.every((b) => b === 0));
  // App resets the visible list to the legacy list, then the persist
  // effects run — the sessions effect consumes its gate token.
  visibleList = readLegacySessions();
  runSessionsPersistEffect(visibleList);
  check(
    'legacy sessions key byte-identical after the lock (the lock wrote nothing)',
    storage.getItem(LEGACY_SESSIONS_KEY) === legacyRawV1,
  );
  check(
    'visible list after lock is the legacy list only',
    visibleList.length === 1 && visibleList[0]?.name === LEGACY.sessionName,
  );
  check('no sealed marker in any plaintext value after lock', noSealedMarkersInPlaintext());
  check('stored ciphertext untouched by the lock', storage.getItem(PROFILE_STORAGE_KEY) === envelopeAfterSave);
  check('gate sessions token was single-use (spent by the lock run)', gate.consume('sessions') === false);

  console.log('— 5. Unlock: the profile’s snapshot is listed and restores whole —');
  const unlocked = await unlockProfile('654321');
  check('unlock with the PIN succeeds', unlocked !== null);
  visibleList = unlocked ? getProfileSessions(unlocked.profile) : [];
  check(
    'visible list after unlock is the profile’s list',
    visibleList.length === 1 && visibleList[0]?.name === SEALED.sessionName,
  );
  const restored = visibleList[0];
  check('restore: tracker work intact', restored?.trackerItems[0]?.company === SEALED.company);
  check('restore: translation intact', restored?.currentTranslation?.commercialTitle === SEALED.title);
  check('restore: tracker note intact', restored?.trackerItems[0]?.notes === SEALED.note);
  check('wrong PIN still unlocks nothing', (await unlockProfile('000000')) === null);

  console.log('— 6. Back in no-profile mode: legacy saves behave exactly as before —');
  // (State after a lock: visible list is the legacy list; the gate
  // token is spent, so the persist effect writes normally.)
  visibleList = readLegacySessions();
  const postLockSnapshot = makeSnapshot('legacy-session-2', NEW_LEGACY_NAME, 'Postlock Co', 'postlock note', 'Postlock Title');
  runSessionsPersistEffect([postLockSnapshot, ...visibleList]);
  const legacyRawV2 = storage.getItem(LEGACY_SESSIONS_KEY) ?? '';
  check('new legacy snapshot persisted to the legacy key', legacyRawV2.includes(NEW_LEGACY_NAME));
  check('the original legacy snapshot is still there', legacyRawV2.includes(LEGACY.sessionName));
  check('no sealed marker reached the legacy key', Object.values(SEALED).every((m) => !legacyRawV2.includes(m)));
  check('stored ciphertext untouched by no-profile saves', storage.getItem(PROFILE_STORAGE_KEY) === envelopeAfterSave);

  console.log('— 7. Privacy wipe: profile snapshots die with the profile —');
  deleteStoredProfile();
  check('profile destroyed by the wipe', !hasStoredProfile());
  check(
    'legacy sessions key survives the wipe, content unchanged',
    storage.getItem(LEGACY_SESSIONS_KEY) === legacyRawV2,
  );
  check(
    'no sealed marker anywhere in storage after the wipe',
    storage.entries().every(([, v]) => Object.values(SEALED).every((m) => !v.includes(m))),
  );

  console.log('— 8. Fresh device, no legacy key at all: it stays absent —');
  storage.clear();
  check('sessions key absent on a fresh device', storage.getItem(LEGACY_SESSIONS_KEY) === null);
  const fresh = await createProfile('112233');
  visibleList = getProfileSessions(fresh.profile);
  visibleList = [sealedSnapshot, ...visibleList];
  await runSessionsSyncEffect(fresh.profile, fresh.key, fresh.saltB64, visibleList);
  check(
    'sessions key STILL absent after a profile-active save (never created)',
    storage.getItem(LEGACY_SESSIONS_KEY) === null,
  );
  check(
    'the snapshot is in the profile on the fresh device too',
    getProfileSessions(fresh.profile)[0]?.name === SEALED.sessionName,
  );
  check('no sealed marker in any plaintext value on the fresh device', noSealedMarkersInPlaintext());

  if (failures > 0) {
    console.error(`\nSMOKE FAILED: ${failures} assertion(s) failed.`);
    process.exit(1);
  }
  console.log('\nSMOKE PASSED: all assertions green.');
}

main().catch((err) => {
  console.error('SMOKE ERRORED:', err);
  process.exit(1);
});
