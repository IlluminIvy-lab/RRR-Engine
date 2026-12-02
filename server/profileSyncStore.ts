import { promises as fs } from 'fs';
import path from 'path';

/**
 * Sealed-profile sync store (Slice 4 — redesign spec §6, sync layer).
 *
 * The server holds CIPHERTEXT ONLY. A record is addressed by a handle
 * the user chose at creation (a word or short phrase — "your profile
 * name"; not secret, and the only identifier the server ever sees).
 * The record is exactly:
 *
 *   { handle, envelope, version, updatedAt }
 *
 * where `envelope` is the Slice 2 SealedEnvelope, byte-for-byte the
 * shape the device writes to its own local storage (v / kdf / salt /
 * nonce / ciphertext). No key material ever reaches this process: the
 * PIN and the key derived from it never leave the device, so this
 * store is structurally incapable of reading a profile's contents —
 * it can hold the envelope, count its bytes, and stamp its writes,
 * and nothing more. The metadata the server can see is exactly the
 * spec's named list: that a profile exists under a handle, the
 * ciphertext's size, and when it was last written (plus the version
 * counter the conflict rule needs).
 *
 * Conflict rule (spec §6 gap, closed for v1): every write carries a
 * version counter. An update must name the version it is based on; a
 * stale base is rejected (the client re-fetches and merges). The
 * store itself never merges — it cannot, it cannot read anything.
 *
 * Backing: this slice implements the store interface against a local
 * JSON file so the endpoints can be exercised end to end. PRODUCTION
 * DECISION LEFT OPEN: Render's filesystem is ephemeral, so the file
 * backing is for tests and local runs only — production needs a
 * managed store (Postgres or equivalent) behind this same interface
 * before real profiles sync. Nothing is provisioned by this slice.
 */

export interface SealedEnvelopeShape {
  v: 1;
  kdf: 'argon2id';
  salt: string;
  nonce: string;
  ciphertext: string;
}

export interface StoredProfileRecord {
  /** The handle as the user typed it (display form). */
  handle: string;
  envelope: SealedEnvelopeShape;
  version: number;
  /** ISO timestamp of the last accepted write. */
  updatedAt: string;
}

export type UpdateResult =
  | { status: 'ok'; record: StoredProfileRecord }
  | { status: 'missing' }
  | { status: 'stale'; currentVersion: number };

export interface ProfileSyncStore {
  get(handleKey: string): Promise<StoredProfileRecord | null>;
  /** 'exists' when the handle is already taken. */
  create(record: StoredProfileRecord): Promise<'created' | 'exists'>;
  update(handleKey: string, envelope: SealedEnvelopeShape, baseVersion: number): Promise<UpdateResult>;
  remove(handleKey: string): Promise<boolean>;
}

/* ------------------------------------------------------------------ */
/* Handle + envelope validation (shape only — never contents)          */
/* ------------------------------------------------------------------ */

/** Handles key records case-insensitively, with whitespace folded —
 *  "My Profile" and "my  profile" are the same profile name. */
export function normalizeHandle(handle: string): string {
  return handle.trim().toLowerCase().replace(/\s+/g, ' ');
}

const HANDLE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} '_-]*$/u;

export function isValidHandle(handle: unknown): handle is string {
  if (typeof handle !== 'string') return false;
  const trimmed = handle.trim();
  return trimmed.length >= 2 && trimmed.length <= 40 && HANDLE_PATTERN.test(trimmed);
}

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/** Caps keep a single record from becoming a storage problem: the
 *  ciphertext cap (~512 KiB of profile JSON) is far beyond any real
 *  profile this app produces. */
const MAX_CIPHERTEXT_CHARS = 700_000;
const MAX_SALT_OR_NONCE_CHARS = 128;

export function isValidEnvelope(value: unknown): value is SealedEnvelopeShape {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  if (e.v !== 1 || e.kdf !== 'argon2id') return false;
  for (const field of ['salt', 'nonce'] as const) {
    const s = e[field];
    if (typeof s !== 'string' || s.length === 0 || s.length > MAX_SALT_OR_NONCE_CHARS) return false;
    if (!BASE64_PATTERN.test(s)) return false;
  }
  const c = e.ciphertext;
  if (typeof c !== 'string' || c.length === 0 || c.length > MAX_CIPHERTEXT_CHARS) return false;
  return BASE64_PATTERN.test(c);
}

/* ------------------------------------------------------------------ */
/* JSON-file backing (tests / local runs — see the header note)        */
/* ------------------------------------------------------------------ */

interface StoreFileShape {
  records: Record<string, StoredProfileRecord>;
}

export class JsonFileProfileSyncStore implements ProfileSyncStore {
  private filePath: string;
  private cache: StoreFileShape | null = null;
  /** Serializes every read-modify-write so concurrent requests can
   *  never interleave a version check with another write. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private async load(): Promise<StoreFileShape> {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as StoreFileShape;
      this.cache = { records: parsed.records ?? {} };
    } catch {
      this.cache = { records: {} };
    }
    return this.cache;
  }

  private async flush(): Promise<void> {
    if (!this.cache) return;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    // Write to a temp file and rename, so a crash mid-write can never
    // leave a torn store behind.
    const tmp = `${this.filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(this.cache), 'utf8');
    await fs.rename(tmp, this.filePath);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.catch(() => {});
    return result;
  }

  async get(handleKey: string): Promise<StoredProfileRecord | null> {
    return this.run(async () => {
      const data = await this.load();
      return data.records[handleKey] ?? null;
    });
  }

  async create(record: StoredProfileRecord): Promise<'created' | 'exists'> {
    return this.run(async () => {
      const data = await this.load();
      const key = normalizeHandle(record.handle);
      if (data.records[key]) return 'exists';
      data.records[key] = record;
      await this.flush();
      return 'created';
    });
  }

  async update(handleKey: string, envelope: SealedEnvelopeShape, baseVersion: number): Promise<UpdateResult> {
    return this.run(async () => {
      const data = await this.load();
      const existing = data.records[handleKey];
      if (!existing) return { status: 'missing' } as UpdateResult;
      if (existing.version !== baseVersion) {
        return { status: 'stale', currentVersion: existing.version } as UpdateResult;
      }
      const next: StoredProfileRecord = {
        handle: existing.handle,
        envelope,
        version: existing.version + 1,
        updatedAt: new Date().toISOString(),
      };
      data.records[handleKey] = next;
      await this.flush();
      return { status: 'ok', record: next } as UpdateResult;
    });
  }

  async remove(handleKey: string): Promise<boolean> {
    return this.run(async () => {
      const data = await this.load();
      if (!data.records[handleKey]) return false;
      delete data.records[handleKey];
      await this.flush();
      return true;
    });
  }
}
