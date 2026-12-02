/**
 * Slice 3 lock-fix functional smoke test — run with:
 *   npx tsx scripts/smoke-slice3-lock.ts
 *
 * Proves that locking the profile fully CLOSES it, headlessly, driving
 * the same utils/profile functions App calls, in the same order App
 * calls them:
 *   1. No-profile path unchanged: an unarmed persist gate consumes
 *      nothing, and persistLegacyWorkSet writes exactly the legacy
 *      behavior (JSON writes; the translation key is removed, not
 *      emptied, when there is no translation).
 *   2. A profile is created and legacy work migrates in (the Slice 3
 *      path): plaintext keys gone, work readable in the profile, a
 *      need added and saved back encrypted (the work-sync path).
 *   3. LOCK, App's exact sequence: arm the gate, wipe the key, drop the
 *      profile, reset the work state to freshWorkState() — then run
 *      the four persist effects exactly as App's effects run them.
 *      Assert: no legacy work key exists, the in-memory state is the
 *      fresh state with no profile data in it, and the stored
 *      ciphertext is byte-identical (lock never writes the profile).
 *   4. Close/reopen while locked: the state initializers would read
 *      only absent legacy keys (fresh state again), and no plaintext
 *      value anywhere in storage carries profile data.
 *   5. Post-lock tool use in the no-profile state: the gate tokens are
 *      spent, so the new session's own work persists as ordinary legacy
 *      data — and ONLY that work; no profile marker reaches plaintext.
 *   6. Unlock with the PIN restores everything: all four work sets and
 *      the needs state, intact. A wrong PIN still unlocks nothing.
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
    LEGACY_WORK_KEYS,
    PROFILE_WORK_SETS,
    createProfile,
    unlockProfile,
    persistProfile,
    migrateLegacyWorkIntoProfile,
    getProfileWork,
    applyAssessmentAnswers,
    profileNeedsAsDetected,
    freshWorkState,
    persistLegacyWorkSet,
    LegacyPersistGate,
  } = profile;
  const { wipeKey } = crypto;

  type WorkSet = (typeof PROFILE_WORK_SETS)[number];
  type WorkState = ReturnType<typeof freshWorkState>;

  const MARK = {
    company: 'LOCK Employer QZ-7741',
    note: 'LOCK-NOTE-991',
    title: 'LOCK TITLE QZ-2210',
    bullet: 'LOCK BULLET QZ-3141',
    pkgTitle: 'LOCK PACKAGE QZ-5530',
    domain: 'LOCK DOMAIN QZ-881',
  };
  const POSTLOCK_COMPANY = 'POSTLOCK Employer QZ-0001';
  const now = new Date().toISOString();

  const seedLegacy = () => {
    storage.setItem(
      LEGACY_WORK_KEYS.trackerItems,
      JSON.stringify([
        {
          id: 'lock-track-1',
          company: MARK.company,
          role: 'Lock Role',
          stage: 'STAGE 1: RESEARCH & TARGETING',
          corridor: 'Atlanta Metro',
          dateAdded: now,
          dateUpdated: now,
          notes: MARK.note,
          nextImmediateAction: 'Lock next step',
          priority: 'high',
          status: 'active',
        },
      ]),
    );
    storage.setItem(
      LEGACY_WORK_KEYS.translation,
      JSON.stringify({
        commercialTitle: MARK.title,
        competencies: { hardSkills: ['lock skill'], softSkills: [] },
        resumeBullets: [MARK.bullet],
        rawExperience: 'lock raw experience',
        timestamp: now,
      }),
    );
    storage.setItem(
      LEGACY_WORK_KEYS.packages,
      JSON.stringify([
        {
          id: 'lock-pkg-1',
          targetJobTitle: MARK.pkgTitle,
          industryOrSector: 'General Operations',
          candidate: {
            fullName: '',
            cityStateZip: 'Atlanta, GA',
            phone: '',
            email: '',
            phoneProvenance: 'missing',
            emailProvenance: 'missing',
          },
          resume: {
            targetTitle: MARK.pkgTitle,
            summary: '',
            competenciesGrid: [],
            professionalExperience: [],
            certificationsAndTraining: [],
            educationAndHopeGrants: [],
          },
          coverLetter: {
            hiringManagerOrDepartment: '',
            targetCompanyOrHospital: '',
            targetRoleTitle: MARK.pkgTitle,
            companyAddressOrCorridor: '',
            openingParagraph: '',
            bodyParagraph: '',
            closingParagraph: '',
            signOff: '',
          },
          createdAt: now,
        },
      ]),
    );
    storage.setItem(
      LEGACY_WORK_KEYS.decisionHistory,
      JSON.stringify([
        {
          id: 'lock-dec-1',
          stepNumber: 1,
          nodeId: 'lock-node',
          phase: 'Days 1–30',
          domain: MARK.domain,
          question: 'Lock question?',
          selectedKey: 'A',
          selectedOptionLabel: 'Lock option',
          actionGuidance: 'Lock guidance',
          gaSpecificResource: 'Lock resource',
          timestamp: now,
        },
      ]),
    );
  };

  /** One persist effect, exactly as App runs it with no profile active:
   *  the gate consumes an armed token in place of the write. */
  const runPersistEffect = (gate: InstanceType<typeof LegacyPersistGate>, set: WorkSet, value: unknown) => {
    if (gate.consume(set)) return;
    persistLegacyWorkSet(set, value);
  };
  /** All four, in App's declaration order, as the lock commit runs them. */
  const runAllPersistEffects = (gate: InstanceType<typeof LegacyPersistGate>, state: WorkState) => {
    runPersistEffect(gate, 'translation', state.translation);
    runPersistEffect(gate, 'packages', state.packages);
    runPersistEffect(gate, 'trackerItems', state.trackerItems);
    runPersistEffect(gate, 'decisionHistory', state.decisionHistory);
  };
  const noProfileMarkersInStorage = (exceptKey?: string) =>
    storage
      .entries()
      .filter(([k]) => k !== exceptKey)
      .every(([, v]) => Object.values(MARK).every((m) => !v.includes(m)));

  console.log('— 1. No-profile path: unarmed gate, legacy writes unchanged —');
  const idleGate = new LegacyPersistGate();
  check('unarmed gate consumes nothing', PROFILE_WORK_SETS.every((s) => idleGate.consume(s) === false));
  persistLegacyWorkSet('trackerItems', [{ id: 'plain-1', company: 'Plain Session Co' }]);
  check(
    'legacy tracker write lands as JSON',
    (storage.getItem(LEGACY_WORK_KEYS.trackerItems) ?? '').includes('Plain Session Co'),
  );
  persistLegacyWorkSet('translation', { commercialTitle: 'Plain Title' });
  check('legacy translation write lands', storage.getItem(LEGACY_WORK_KEYS.translation) !== null);
  persistLegacyWorkSet('translation', null);
  check('null translation removes the key (not empties it)', storage.getItem(LEGACY_WORK_KEYS.translation) === null);
  storage.clear();

  console.log('— 2. Create profile + migrate + save a need back —');
  seedLegacy();
  const created = await createProfile('654321');
  const migration = await migrateLegacyWorkIntoProfile(created.key, created.saltB64, created.profile);
  check('all four sets migrated', migration.migrated.length === 4, `migrated=${migration.migrated.join(',')}`);
  // Hydration, as App does on unlock/create: profile work → App state.
  const held = getProfileWork(created.profile);
  const appState: WorkState = {
    trackerItems: held.trackerItems ?? [],
    translation: held.translation ?? null,
    packages: held.packages ?? [],
    decisionHistory: held.decisionHistory ?? [],
  };
  check('app state holds the migrated tracker item', appState.trackerItems[0]?.company === MARK.company);
  check('app state holds the migrated translation', appState.translation?.commercialTitle === MARK.title);
  // A need named while unlocked, saved back encrypted (work-sync path).
  applyAssessmentAnswers(created.profile, ['housing', 'work']);
  await persistProfile(created.key, created.saltB64, created.profile);
  const envelopeBeforeLock = storage.getItem(PROFILE_STORAGE_KEY);
  check('envelope stored before lock', typeof envelopeBeforeLock === 'string' && envelopeBeforeLock.length > 0);
  for (const set of PROFILE_WORK_SETS) {
    check(`legacy key absent while profile active: ${set}`, storage.getItem(LEGACY_WORK_KEYS[set]) === null);
  }

  console.log('— 3. LOCK: gate armed, key wiped, state reset, effects run —');
  const gate = new LegacyPersistGate();
  gate.armAll();
  wipeKey(created.key);
  check('key material zeroed by the wipe', created.key.every((b) => b === 0));
  const lockedState = freshWorkState();
  runAllPersistEffects(gate, lockedState);
  for (const set of PROFILE_WORK_SETS) {
    check(`no legacy work key (re)created by the lock: ${set}`, storage.getItem(LEGACY_WORK_KEYS[set]) === null);
  }
  check('in-memory translation cleared', lockedState.translation === null);
  check('in-memory packages cleared', lockedState.packages.length === 0);
  check('in-memory decision history cleared', lockedState.decisionHistory.length === 0);
  check(
    'in-memory tracker is the fresh seed state',
    lockedState.trackerItems.map((i) => i.id).join(',') === 'track-seed-1,track-seed-2',
  );
  check(
    'no profile data anywhere in the in-memory state',
    Object.values(MARK).every((m) => !JSON.stringify(lockedState).includes(m)),
  );
  check(
    'stored ciphertext untouched by the lock',
    storage.getItem(PROFILE_STORAGE_KEY) === envelopeBeforeLock,
  );
  check(
    'gate tokens were single-use (all spent by the lock run)',
    PROFILE_WORK_SETS.every((s) => gate.consume(s) === false),
  );

  console.log('— 4. Close / reopen while locked —');
  check(
    'the only key in storage is the sealed profile',
    storage.entries().map(([k]) => k).join(',') === PROFILE_STORAGE_KEY,
    `keys=${storage.entries().map(([k]) => k).join(',')}`,
  );
  check('no profile marker in any stored value', noProfileMarkersInStorage());
  const decodedCipher = Buffer.from(
    JSON.parse(storage.getItem(PROFILE_STORAGE_KEY) ?? '{}').ciphertext ?? '',
    'base64',
  ).toString('latin1');
  check(
    'no profile marker in the decoded ciphertext',
    Object.values(MARK).every((m) => !decodedCipher.includes(m)),
  );
  // The reopen initializers read the legacy keys: all absent, so the
  // reopened app would build freshWorkState() — nothing to read back.
  check(
    'reopen would find no legacy key to read profile work from',
    PROFILE_WORK_SETS.every((s) => storage.getItem(LEGACY_WORK_KEYS[s]) === null),
  );

  console.log('— 5. Post-lock tool use writes only the new session’s own data —');
  lockedState.trackerItems = [
    {
      id: 'postlock-track-1',
      company: POSTLOCK_COMPANY,
      role: 'Post-lock Role',
      stage: 'STAGE 1: RESEARCH & TARGETING',
      corridor: 'Atlanta Metro',
      notes: 'written after the lock, in the no-profile state',
      nextImmediateAction: 'Post-lock next step',
      priority: 'medium',
      dateAdded: now,
      dateUpdated: now,
      status: 'active',
    },
  ];
  runPersistEffect(gate, 'trackerItems', lockedState.trackerItems);
  const postLockRaw = storage.getItem(LEGACY_WORK_KEYS.trackerItems) ?? '';
  check('post-lock tracker work persists as ordinary legacy data', postLockRaw.includes(POSTLOCK_COMPANY));
  check(
    'post-lock plaintext holds none of the profile’s work',
    Object.values(MARK).every((m) => !postLockRaw.includes(m)),
  );
  runPersistEffect(gate, 'translation', lockedState.translation);
  check('post-lock translation effect keeps the key absent', storage.getItem(LEGACY_WORK_KEYS.translation) === null);
  check('no profile marker in any stored value after post-lock use', noProfileMarkersInStorage(PROFILE_STORAGE_KEY));
  check(
    'stored ciphertext still untouched after post-lock use',
    storage.getItem(PROFILE_STORAGE_KEY) === envelopeBeforeLock,
  );

  console.log('— 6. Unlock restores everything —');
  const unlocked = await unlockProfile('654321');
  check('unlock with the PIN succeeds after the lock', unlocked !== null);
  const restored = unlocked ? getProfileWork(unlocked.profile) : {};
  check('tracker work intact', restored.trackerItems?.[0]?.company === MARK.company);
  check('translation intact', restored.translation?.commercialTitle === MARK.title);
  check('package intact', restored.packages?.[0]?.targetJobTitle === MARK.pkgTitle);
  check('decision history intact', restored.decisionHistory?.[0]?.domain === MARK.domain);
  check(
    'needs state intact (housing still active)',
    unlocked !== null && profileNeedsAsDetected(unlocked.profile).some((n) => n.category === 'housing'),
  );
  check('wrong PIN still unlocks nothing', (await unlockProfile('000000')) === null);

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
