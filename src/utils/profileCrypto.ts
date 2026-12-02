// The sumo build: crypto_pwhash (Argon2id) is not in the standard
// libsodium-wrappers build. See src/libsodium-sumo.d.ts for the types.
import sodium from 'libsodium-wrappers-sumo';

/**
 * Profile encryption primitives (Slice 2 — redesign spec §6, on-device half).
 *
 * The profile is encrypted on the device before it touches storage. The
 * key is derived from the user's PIN (4–6 digits) with Argon2id via
 * libsodium's crypto_pwhash, and encryption is XSalsa20-Poly1305
 * (crypto_secretbox): the Poly1305 MAC is also the wrong-PIN detector —
 * a wrong PIN derives a wrong key and decryption simply fails.
 *
 * Parameters, chosen heavy on purpose: the PIN space is small (10,000 to
 * 1,000,000), so the derivation cost is the only throttle on guessing.
 * Argon2id with opslimit 4 / memlimit 128 MiB runs in roughly 1–3
 * seconds on a low-end phone — slow enough to matter to a guesser, fast
 * enough for a person unlocking their own profile. The PIN itself and
 * the derived key are never written anywhere; the key lives in memory
 * for the session only (held by App, zeroed on lock/wipe).
 */

export const ARGON2_OPSLIMIT = 4;
export const ARGON2_MEMLIMIT = 128 * 1024 * 1024; // 128 MiB
const KEY_BYTES = 32; // crypto_secretbox key length

export interface SealedEnvelope {
  v: 1;
  kdf: 'argon2id';
  /** base64 — random per profile, stored in the clear (it is not secret). */
  salt: string;
  /** base64 — random per write, stored in the clear (it is not secret). */
  nonce: string;
  /** base64 — the encrypted profile. The only profile data at rest. */
  ciphertext: string;
}

let readyPromise: Promise<void> | null = null;
function ensureReady(): Promise<void> {
  if (!readyPromise) readyPromise = sodium.ready;
  return readyPromise;
}

/** Derive the 32-byte secretbox key from a PIN and a base64 salt. */
export async function deriveKeyFromPin(pin: string, saltB64: string): Promise<Uint8Array> {
  await ensureReady();
  const salt = sodium.from_base64(saltB64, sodium.base64_variants.ORIGINAL);
  return sodium.crypto_pwhash(
    KEY_BYTES,
    pin,
    salt,
    ARGON2_OPSLIMIT,
    ARGON2_MEMLIMIT,
    sodium.crypto_pwhash_ALG_ARGON2ID13
  );
}

/** Generate a fresh base64 salt for a new profile. */
export async function newSaltB64(): Promise<string> {
  await ensureReady();
  return sodium.to_base64(
    sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES),
    sodium.base64_variants.ORIGINAL
  );
}

/** Encrypt a UTF-8 plaintext under an in-memory key. Returns the envelope
 *  fields (nonce + ciphertext) to store alongside the salt. */
export async function encryptWithKey(
  key: Uint8Array,
  plaintext: string
): Promise<{ nonce: string; ciphertext: string }> {
  await ensureReady();
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
  const cipher = sodium.crypto_secretbox_easy(sodium.from_string(plaintext), nonce, key);
  return {
    nonce: sodium.to_base64(nonce, sodium.base64_variants.ORIGINAL),
    ciphertext: sodium.to_base64(cipher, sodium.base64_variants.ORIGINAL),
  };
}

/** Decrypt an envelope's ciphertext under an in-memory key. Throws when
 *  the key is wrong (MAC check fails) — callers treat that as "wrong PIN". */
export async function decryptWithKey(key: Uint8Array, envelope: SealedEnvelope): Promise<string> {
  await ensureReady();
  const nonce = sodium.from_base64(envelope.nonce, sodium.base64_variants.ORIGINAL);
  const cipher = sodium.from_base64(envelope.ciphertext, sodium.base64_variants.ORIGINAL);
  const plain = sodium.crypto_secretbox_open_easy(cipher, nonce, key);
  return sodium.to_string(plain);
}

/** Best-effort zeroing of key material before it is dropped. */
export function wipeKey(key: Uint8Array | null): void {
  if (key) key.fill(0);
}
