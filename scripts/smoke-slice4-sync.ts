/**
 * Slice 4 functional smoke test — run with:
 *   npm run build && npx tsx scripts/smoke-slice4-sync.ts
 *
 * Exercises the REAL sync endpoints of the built server
 * (dist/server.cjs, spawned against a throwaway store file) through
 * the same utils/profileSync functions App calls, in the same order
 * App calls them:
 *   1. Device A creates a profile and turns the other-devices copy
 *      on. The raw store file holds the handle and a version-1
 *      record whose shape is exactly {handle, envelope, version,
 *      updatedAt}; no marker plaintext appears in the file or in the
 *      decoded ciphertext.
 *   2. Device B (fresh storage) opens the kept copy with handle +
 *      PIN and decrypts the profile intact; the envelope it stores
 *      locally then unlocks with the PIN like any local profile.
 *   3. Wrong PIN → 'wrong-pin'; unknown handle → 'not-found'.
 *   4. Device B saves a change (push → version 2). Device A, still
 *      holding version 1, saves its own change: the stale write is
 *      rejected, the merge runs, and the merged profile holds BOTH
 *      devices' needs at server version 3 — locally stored too.
 *   5. Turning the copy off deletes the server record (GET → 404).
 *   6. A sync-off profile never touches the server: the store file
 *      is byte-identical across its whole lifecycle, and no sync
 *      settings exist on its device.
 *   7. Envelope fetches are throttled per handle (a 429 arrives) —
 *      run last, because the limiter saturates the handle's window.
 *
 * Exits non-zero on the first failed assertion.
 */

import { spawn, ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

/* Minimal localStorage shim (profile.ts / profileSync.ts talk to the
 * global). Devices are swapped by replacing the global. */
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
const deviceA = new MemoryStorage();
const deviceB = new MemoryStorage();
const deviceC = new MemoryStorage();
function useDevice(storage: MemoryStorage) {
  (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage;
}
useDevice(deviceA);

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const PORT = 19341;
const BASE = `http://127.0.0.1:${PORT}`;
const HANDLE = 'river stone';
const PIN = '654321';
const MARK = {
  name: 'SYNC PERSON QZ-7101',
  signalB: 'SYNC B SIGNAL QZ-7104',
  signalA: 'SYNC A SIGNAL QZ-7105',
  labelC: 'SYNC C LABEL QZ-7106',
};

async function waitForServer(proc: ChildProcess): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (proc.exitCode !== null) throw new Error(`server exited early with ${proc.exitCode}`);
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('server did not come up');
}

async function main() {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rrr-slice4-'));
  const storePath = path.join(tmpDir, 'store.json');
  const server = spawn('node', ['dist/server.cjs'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), PROFILE_STORE_PATH: storePath },
    stdio: 'ignore',
  });

  try {
    await waitForServer(server);

    const profile = await import('../src/utils/profile');
    const sync = await import('../src/utils/profileSync');
    const {
      createProfile,
      unlockProfile,
      persistProfile,
      writeStoredEnvelope,
      hasStoredProfile,
      mergeDetectedNeeds,
    } = profile;
    const {
      setSyncApiBase,
      enableSync,
      disableSync,
      pushProfile,
      fetchRemoteProfile,
      readSyncSettings,
      writeSyncSettings,
    } = sync;
    setSyncApiBase(BASE);

    const need = (category: 'food' | 'money', signal: string) => ({
      category,
      label: `Need ${category}`,
      urgency: category === 'food' ? 2 : 5,
      vaultCategory: category === 'food' ? 'Food Assistance' : 'Second Chance Banking',
      signal,
    });

    console.log('— 1. Device A: create + turn the copy on; the store holds ciphertext only —');
    useDevice(deviceA);
    const created = await createProfile(PIN);
    created.profile.preferences.addressedAs = MARK.name;
    await persistProfile(created.key, created.saltB64, created.profile);
    const enableResult = await enableSync(HANDLE, created.key, created.saltB64, created.profile);
    check('enableSync succeeds', enableResult === 'ok', enableResult);
    check('sync settings recorded (handle + version 1)', readSyncSettings()?.serverVersion === 1);
    const storeRaw = await fs.readFile(storePath, 'utf8');
    check('store file names the handle', storeRaw.includes(`"handle":"${HANDLE}"`) || storeRaw.includes(HANDLE));
    check('no marker plaintext anywhere in the store file', !storeRaw.includes(MARK.name));
    const parsedStore = JSON.parse(storeRaw) as { records: Record<string, unknown> };
    const record = Object.values(parsedStore.records)[0] as Record<string, unknown>;
    check(
      'record shape is exactly {handle, envelope, version, updatedAt}',
      JSON.stringify(Object.keys(record).sort()) === JSON.stringify(['envelope', 'handle', 'updatedAt', 'version']),
      Object.keys(record).join(','),
    );
    check('record version is 1', record.version === 1);
    const envelope = record.envelope as Record<string, unknown>;
    check(
      'envelope shape is exactly {v, kdf, salt, nonce, ciphertext}',
      JSON.stringify(Object.keys(envelope).sort()) === JSON.stringify(['ciphertext', 'kdf', 'nonce', 'salt', 'v']),
    );
    const decodedCipher = Buffer.from(String(envelope.ciphertext), 'base64').toString('latin1');
    check('no marker readable in the decoded ciphertext', !decodedCipher.includes(MARK.name));

    console.log('— 2. Device B: open the kept copy with handle + PIN —');
    useDevice(deviceB);
    check('device B starts with no profile and no sync settings', !hasStoredProfile() && readSyncSettings() === null);
    const remote = await fetchRemoteProfile(HANDLE, PIN);
    check('remote open succeeds', remote.status === 'ok', remote.status);
    if (remote.status !== 'ok') throw new Error('cannot continue without the remote open');
    check('profile content intact (address preference)', remote.profile.preferences.addressedAs === MARK.name);
    check('server version reported as 1', remote.serverVersion === 1);
    // App's activation: store the envelope verbatim + the settings.
    writeStoredEnvelope(remote.envelope);
    writeSyncSettings({ handle: HANDLE, serverVersion: remote.serverVersion, lastSyncedAt: new Date().toISOString() });
    check('device B now holds a local profile', hasStoredProfile());
    const localUnlock = await unlockProfile(PIN);
    check('the stored copy unlocks locally with the PIN', localUnlock?.profile.preferences.addressedAs === MARK.name);

    console.log('— 3. Wrong PIN and unknown handle fail plainly —');
    const wrongPin = await fetchRemoteProfile(HANDLE, '000000');
    check('wrong PIN → wrong-pin', wrongPin.status === 'wrong-pin', wrongPin.status);
    const unknown = await fetchRemoteProfile('no such name', PIN);
    check('unknown handle → not-found', unknown.status === 'not-found', unknown.status);

    console.log('— 4. Two devices write: the stale write merges instead of overwriting —');
    // Device B adds a need and pushes → version 2.
    const bProfile = remote.profile;
    mergeDetectedNeeds(bProfile, [need('food', MARK.signalB)]);
    await persistProfile(remote.key, remote.saltB64, bProfile);
    const bPush = await pushProfile(remote.key, remote.saltB64, bProfile);
    check('device B push succeeds', bPush.status === 'pushed', bPush.status);
    check('device B settings now at version 2', readSyncSettings()?.serverVersion === 2);
    // Device A (still holding version 1) adds its own need and pushes.
    useDevice(deviceA);
    check('device A settings still at version 1', readSyncSettings()?.serverVersion === 1);
    mergeDetectedNeeds(created.profile, [need('money', MARK.signalA)]);
    await persistProfile(created.key, created.saltB64, created.profile);
    const aPush = await pushProfile(created.key, created.saltB64, created.profile);
    check('device A stale push resolves as a merge', aPush.status === 'merged', aPush.status);
    if (aPush.status === 'merged') {
      const signals = aPush.profile.needs.map((n) => n.signal);
      check('merged profile holds BOTH devices’ needs', signals.includes(MARK.signalA) && signals.includes(MARK.signalB), signals.join(','));
      check('merged profile keeps the address preference', aPush.profile.preferences.addressedAs === MARK.name);
    }
    check('device A settings now at version 3', readSyncSettings()?.serverVersion === 3);
    const afterMerge = JSON.parse(await fs.readFile(storePath, 'utf8')) as { records: Record<string, { version: number }> };
    check('server record is at version 3', Object.values(afterMerge.records)[0]?.version === 3);
    const aLocal = await unlockProfile(PIN);
    check(
      'device A’s local copy decrypts to the merged profile',
      (aLocal?.profile.needs ?? []).some((n) => n.signal === MARK.signalB),
    );

    console.log('— 5. Turning the copy off deletes the server record —');
    useDevice(deviceA);
    const disableResult = await disableSync();
    check('disableSync deletes the kept copy', disableResult === 'deleted', disableResult);
    check('sync settings cleared on device A', readSyncSettings() === null);
    const goneRes = await fetch(`${BASE}/api/profile-sync/${encodeURIComponent(HANDLE)}`);
    check('GET after delete → 404', goneRes.status === 404, String(goneRes.status));

    console.log('— 6. A sync-off profile never touches the server —');
    const storeBefore = await fs.readFile(storePath, 'utf8');
    useDevice(deviceC);
    const c = await createProfile('112233');
    c.profile.needs.push({
      category: 'food',
      label: MARK.labelC,
      urgency: 2,
      vaultCategory: 'Food Assistance',
      source: 'words',
      status: 'active',
      lastUpdated: new Date().toISOString(),
    });
    await persistProfile(c.key, c.saltB64, c.profile);
    const cPush = await pushProfile(c.key, c.saltB64, c.profile);
    check('push with sync off is a no-op', cPush.status === 'off', cPush.status);
    check('no sync settings on the sync-off device', readSyncSettings() === null);
    const storeAfter = await fs.readFile(storePath, 'utf8');
    check('store file byte-identical across the sync-off lifecycle', storeAfter === storeBefore);

    console.log('— 7. Fetches are throttled per handle —');
    // Runs last on purpose: the limiter counts fetches before the
    // record lookup, so it saturates this handle's window — any
    // earlier step that still needed clean responses would see 429s.
    let saw429 = false;
    for (let i = 0; i < 40 && !saw429; i++) {
      const res = await fetch(`${BASE}/api/profile-sync/${encodeURIComponent(HANDLE)}`);
      if (res.status === 429) saw429 = true;
    }
    check('a 429 arrives within 40 fetches', saw429);
  } finally {
    server.kill('SIGTERM');
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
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
