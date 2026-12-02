/**
 * Slice 3 functional smoke test — run with: npx tsx scripts/smoke-slice3.ts
 *
 * Proves the legacy → profile work migration end to end, headlessly:
 *   1. No-profile path: legacy plaintext keys sit untouched and no
 *      profile exists (the tools' pre-redesign behavior).
 *   2. Profile creation + migration: seeded legacy plaintext work data
 *      (tracker, translation, packages, decision history) is copied
 *      into the encrypted profile; the plaintext legacy keys are gone;
 *      the stored ciphertext contains none of the seeded plaintext.
 *   3. Unlock with the PIN reads the migrated work back; a wrong PIN
 *      unlocks nothing.
 *   4. Needs flow on the unlocked profile: an assessment answer adds an
 *      active need; marking it addressed removes it from the active
 *      (advisor-facing) list.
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
  const {
    PROFILE_STORAGE_KEY,
    LEGACY_WORK_KEYS,
    hasStoredProfile,
    readStoredEnvelope,
    createProfile,
    unlockProfile,
    migrateLegacyWorkIntoProfile,
    getProfileWork,
    applyAssessmentAnswers,
    setNeedStatus,
    profileNeedsAsDetected,
  } = profile;

  const MARK = {
    company: 'SMOKE Employer QZ-7741',
    note: 'SMOKE-NOTE-991',
    title: 'SMOKE TITLE QZ-2210',
    bullet: 'SMOKE BULLET QZ-3141',
    pkgTitle: 'SMOKE PACKAGE QZ-5530',
    domain: 'SMOKE DOMAIN QZ-881',
  };
  const now = new Date().toISOString();

  const seedLegacy = () => {
    storage.setItem(
      LEGACY_WORK_KEYS.trackerItems,
      JSON.stringify([
        {
          id: 'smoke-track-1',
          company: MARK.company,
          role: 'Smoke Role',
          stage: 'STAGE 1: RESEARCH & TARGETING',
          corridor: 'Atlanta Metro',
          dateAdded: now,
          dateUpdated: now,
          notes: MARK.note,
          nextImmediateAction: 'Smoke next step',
          priority: 'high',
          status: 'active',
        },
      ]),
    );
    storage.setItem(
      LEGACY_WORK_KEYS.translation,
      JSON.stringify({
        commercialTitle: MARK.title,
        competencies: { hardSkills: ['smoke skill'], softSkills: [] },
        resumeBullets: [MARK.bullet],
        rawExperience: 'smoke raw experience',
        timestamp: now,
      }),
    );
    storage.setItem(
      LEGACY_WORK_KEYS.packages,
      JSON.stringify([
        {
          id: 'smoke-pkg-1',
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
          id: 'smoke-dec-1',
          stepNumber: 1,
          nodeId: 'smoke-node',
          phase: 'Days 1–30',
          domain: MARK.domain,
          question: 'Smoke question?',
          selectedKey: 'A',
          selectedOptionLabel: 'Smoke option',
          actionGuidance: 'Smoke guidance',
          gaSpecificResource: 'Smoke resource',
          timestamp: now,
        },
      ]),
    );
  };

  console.log('— 1. No-profile path leaves legacy plaintext untouched —');
  seedLegacy();
  check('no profile stored yet', hasStoredProfile() === false);
  check('no envelope readable', readStoredEnvelope() === null);
  check(
    'legacy tracker key untouched',
    (storage.getItem(LEGACY_WORK_KEYS.trackerItems) ?? '').includes(MARK.company),
  );
  check(
    'legacy translation key untouched',
    (storage.getItem(LEGACY_WORK_KEYS.translation) ?? '').includes(MARK.title),
  );
  check(
    'legacy packages key untouched',
    (storage.getItem(LEGACY_WORK_KEYS.packages) ?? '').includes(MARK.pkgTitle),
  );
  check(
    'legacy decision key untouched',
    (storage.getItem(LEGACY_WORK_KEYS.decisionHistory) ?? '').includes(MARK.domain),
  );

  console.log('— 2. Create profile + migrate —');
  const created = await createProfile('654321');
  const result = await migrateLegacyWorkIntoProfile(created.key, created.saltB64, created.profile);
  check(
    'all four sets migrated',
    ['trackerItems', 'translation', 'packages', 'decisionHistory'].every((s) =>
      (result.migrated as string[]).includes(s),
    ),
    `migrated=${result.migrated.join(',')}`,
  );
  const work = getProfileWork(created.profile);
  check('tracker item readable in profile', work.trackerItems?.[0]?.company === MARK.company);
  check('translation readable in profile', work.translation?.commercialTitle === MARK.title);
  check('package readable in profile', work.packages?.[0]?.targetJobTitle === MARK.pkgTitle);
  check('decision step readable in profile', work.decisionHistory?.[0]?.domain === MARK.domain);
  for (const set of ['trackerItems', 'translation', 'packages', 'decisionHistory'] as const) {
    check(`legacy key removed: ${set}`, storage.getItem(LEGACY_WORK_KEYS[set]) === null);
  }

  console.log('— 3. Ciphertext holds no plaintext work data —');
  const envelopeRaw = storage.getItem(PROFILE_STORAGE_KEY) ?? '';
  check('envelope stored', envelopeRaw.length > 0);
  const envelope = readStoredEnvelope();
  check('envelope parses', envelope !== null);
  const decodedCipher = Buffer.from(envelope?.ciphertext ?? '', 'base64').toString('latin1');
  for (const [label, marker] of Object.entries(MARK)) {
    check(
      `marker absent from stored profile (${label})`,
      !envelopeRaw.includes(marker) && !decodedCipher.includes(marker),
    );
  }

  console.log('— 4. Unlock reads the work back; wrong PIN reads nothing —');
  const unlocked = await unlockProfile('654321');
  check('unlock with the PIN succeeds', unlocked !== null);
  const unlockedWork = unlocked ? getProfileWork(unlocked.profile) : {};
  check(
    'migrated tracker item survives the round trip',
    unlockedWork.trackerItems?.[0]?.company === MARK.company,
  );
  check(
    'migrated translation survives the round trip',
    unlockedWork.translation?.commercialTitle === MARK.title,
  );
  const wrongPin = await unlockProfile('000000');
  check('wrong PIN unlocks nothing', wrongPin === null);

  console.log('— 5. Needs flow: assess → active → addressed —');
  if (unlocked) {
    applyAssessmentAnswers(unlocked.profile, ['housing', 'work']);
    const active = profileNeedsAsDetected(unlocked.profile);
    check('housing need active after assessment', active.some((n) => n.category === 'housing'));
    check(
      'setNeedStatus reports the change',
      setNeedStatus(unlocked.profile, 'housing', 'addressed') === true,
    );
    check(
      'addressed need leaves the active list',
      !profileNeedsAsDetected(unlocked.profile).some((n) => n.category === 'housing'),
    );
    check(
      'need itself is kept, marked addressed',
      unlocked.profile.needs.find((n) => n.category === 'housing')?.status === 'addressed',
    );
  } else {
    check('needs flow ran (requires a successful unlock)', false);
  }

  console.log('— 6. Second migration is a no-op (profile already holds the sets) —');
  seedLegacy(); // plaintext reappears, as a later no-profile visit would write it
  if (unlocked) {
    const again = await migrateLegacyWorkIntoProfile(unlocked.key, unlocked.saltB64, unlocked.profile);
    check('nothing re-migrated', again.migrated.length === 0, `migrated=${again.migrated.join(',')}`);
    check(
      'profile copy not overwritten by the older plaintext',
      getProfileWork(unlocked.profile).trackerItems?.[0]?.company === MARK.company,
    );
  } else {
    check('second-migration check ran (requires a successful unlock)', false);
  }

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
