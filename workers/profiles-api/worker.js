// RRR Profiles API — cross-device saved profiles for the RRR Engine.
//
// Storage: Cloudflare D1 database "rrr-profiles" (binding: DB). D1 is a
// real, persistent database — profiles survive device switches, browser
// changes, and server restarts. Nothing is stored in files on any app
// server (Render's filesystem is ephemeral and would wipe them).
//
// Access model (least identity, per Ivy's Dec 2, 2026 direction):
// - No email, no account, no OAuth. A profile is opened by a
//   server-generated access code plus a user-chosen PIN (4-6 digits).
// - The PIN is never stored. Only a PBKDF2-SHA256 hash (100,000
//   iterations, per-profile random salt) is kept.
// - Unlock returns a random session token (12-hour expiry). Only the
//   SHA-256 hash of the token is stored; the raw credentials are never
//   sent again after unlock.
// - Brute-force guard: 5 failed unlock attempts inside 15 minutes locks
//   that access code for 15 minutes. A successful unlock clears the
//   failure count.
// - Recovery (v2, Ivy approved Dec 2, 2026): at creation the user also
//   gets a one-time recovery code (16 characters), shown once. Only
//   hashes of it are stored. Entering it opens the profile once, forces
//   a PIN reset before anything can be saved, kills every other
//   session, and rotates the recovery code — the used code dies and a
//   new one is issued. Wrong recovery codes throttle the same way
//   wrong PINs do. If the recovery code is also lost, the profile
//   cannot be opened; the data stays in the database, so an
//   operator-assisted reset remains possible later if Ivy allows one.

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
const PBKDF2_ITERATIONS = 100000; // WebCrypto on Workers caps PBKDF2 at 100,000 iterations
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_PROFILE_BYTES = 400000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '86400',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

function randomBytes(n) {
  const buf = new Uint8Array(n);
  crypto.getRandomValues(buf);
  return buf;
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function b64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return bytesToHex(new Uint8Array(digest));
}

async function hashPin(pin, saltBytes) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    key,
    256
  );
  return new Uint8Array(bits);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function generateAccessCode() {
  const bytes = randomBytes(12);
  let raw = '';
  for (let i = 0; i < 12; i++) raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function generateRecoveryCode() {
  const bytes = randomBytes(16);
  let raw = '';
  for (let i = 0; i < 16; i++) raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function normalizeAccessCode(input) {
  const raw = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length !== 12) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

function normalizeRecoveryCode(input) {
  const raw = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length !== 16) return null;
  return raw;
}

function validPin(pin) {
  return typeof pin === 'string' && /^\d{4,6}$/.test(pin);
}

function validProfile(profile) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false;
  try {
    return JSON.stringify(profile).length <= MAX_PROFILE_BYTES;
  } catch {
    return false;
  }
}

async function createSession(env, accessCode, mustResetPin = false) {
  const token = bytesToHex(randomBytes(32));
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, access_code, expires_at, created_at, must_reset_pin) VALUES (?, ?, ?, ?, ?)')
    .bind(tokenHash, accessCode, now + SESSION_TTL_MS, now, mustResetPin ? 1 : 0)
    .run();
  return { token, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

async function sessionInfo(env, req) {
  const auth = req.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const tokenHash = await sha256Hex(match[1].trim());
  const row = await env.DB.prepare('SELECT access_code, expires_at, must_reset_pin FROM sessions WHERE token_hash = ?')
    .bind(tokenHash)
    .first();
  if (!row || row.expires_at <= Date.now()) return null;
  return { accessCode: row.access_code, mustResetPin: !!row.must_reset_pin, tokenHash };
}

async function recordFailureIn(env, table, keyColumn, key, maxFails = MAX_FAILS) {
  const now = Date.now();
  const row = await env.DB.prepare(`SELECT fail_count, window_start, locked_until FROM ${table} WHERE ${keyColumn} = ?`)
    .bind(key)
    .first();
  if (row && row.locked_until > now) return row.locked_until;
  let count = 1;
  let windowStart = now;
  if (row && now - row.window_start < FAIL_WINDOW_MS) {
    count = row.fail_count + 1;
    windowStart = row.window_start;
  }
  let lockedUntil = 0;
  if (count >= maxFails) {
    lockedUntil = now + LOCKOUT_MS;
    count = 0;
    windowStart = now;
  }
  await env.DB.prepare(
    `INSERT INTO ${table} (${keyColumn}, fail_count, window_start, locked_until) VALUES (?, ?, ?, ?) ` +
      `ON CONFLICT(${keyColumn}) DO UPDATE SET fail_count = excluded.fail_count, window_start = excluded.window_start, locked_until = excluded.locked_until`
  )
    .bind(key, count, windowStart, lockedUntil)
    .run();
  return lockedUntil;
}

async function lockedUntilIn(env, table, keyColumn, key) {
  const row = await env.DB.prepare(`SELECT locked_until FROM ${table} WHERE ${keyColumn} = ?`)
    .bind(key)
    .first();
  return row ? row.locked_until || 0 : 0;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    try {
      if (path === '/health' && req.method === 'GET') {
        return json({ status: 'ok', service: 'rrr-profiles-api' });
      }

      // ---- Create a new profile -------------------------------------
      if (path === '/profiles' && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        if (!body || !validPin(body.pin)) {
          return json({ error: 'A PIN of 4 to 6 digits is required.' }, 400);
        }
        const profile = body.profile ?? {};
        if (!validProfile(profile)) {
          return json({ error: 'Profile data is missing or too large.' }, 400);
        }
        const salt = randomBytes(16);
        const pinHash = await hashPin(body.pin, salt);
        const recoveryCode = generateRecoveryCode();
        const recoverySalt = randomBytes(16);
        const recoveryHash = await hashPin(recoveryCode.replace(/-/g, ''), recoverySalt);
        const recoveryLookup = await sha256Hex(recoveryCode.replace(/-/g, ''));
        const nowIso = new Date().toISOString();
        let accessCode = null;
        for (let attempt = 0; attempt < 5 && !accessCode; attempt++) {
          const candidate = generateAccessCode();
          try {
            await env.DB.prepare(
              'INSERT INTO profiles (access_code, pin_hash, pin_salt, profile_json, created_at, updated_at, recovery_lookup, recovery_hash, recovery_salt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
            )
              .bind(candidate, b64(pinHash), b64(salt), JSON.stringify(profile), nowIso, nowIso, recoveryLookup, b64(recoveryHash), b64(recoverySalt))
              .run();
            accessCode = candidate;
          } catch (e) {
            if (!String(e).includes('UNIQUE')) throw e;
          }
        }
        if (!accessCode) return json({ error: 'Could not create a profile. Please try again.' }, 500);
        const session = await createSession(env, accessCode);
        return json({ accessCode, recoveryCode, token: session.token, expiresAt: session.expiresAt }, 201);
      }

      // ---- Unlock an existing profile -------------------------------
      if (path === '/profiles/unlock' && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        const accessCode = body ? normalizeAccessCode(body.accessCode) : null;
        if (!accessCode || !body || !validPin(body.pin)) {
          return json({ error: 'Access code or PIN not recognized.' }, 401);
        }
        const now = Date.now();
        const lockedUntil0 = await lockedUntilIn(env, 'unlock_attempts', 'access_code', accessCode);
        if (lockedUntil0 > now) {
          return json(
            { error: 'Too many wrong tries. This profile is locked for a short while — try again later.', retryAfterSeconds: Math.ceil((lockedUntil0 - now) / 1000) },
            429
          );
        }
        const row = await env.DB.prepare('SELECT pin_hash, pin_salt FROM profiles WHERE access_code = ?')
          .bind(accessCode)
          .first();
        let ok = false;
        if (row) {
          const candidate = await hashPin(body.pin, unb64(row.pin_salt));
          ok = timingSafeEqual(candidate, unb64(row.pin_hash));
        }
        if (!ok) {
          const lockedUntil = await recordFailureIn(env, 'unlock_attempts', 'access_code', accessCode);
          if (lockedUntil > now) {
            return json(
              { error: 'Too many wrong tries. This profile is locked for a short while — try again later.', retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) },
              429
            );
          }
          return json({ error: 'Access code or PIN not recognized.' }, 401);
        }
        await env.DB.prepare('DELETE FROM unlock_attempts WHERE access_code = ?').bind(accessCode).run();
        const session = await createSession(env, accessCode);
        return json({ accessCode, token: session.token, expiresAt: session.expiresAt });
      }

      // ---- Recover with the one-time recovery code -------------------
      if (path === '/profiles/recover' && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        const rawRecovery = body ? normalizeRecoveryCode(body.recoveryCode) : null;
        if (!rawRecovery) {
          return json({ error: 'Recovery code not recognized.' }, 401);
        }
        const now = Date.now();
        const lookup = await sha256Hex(rawRecovery);
        const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
        const ipKey = `ip:${ip}`;
        for (const key of [lookup, ipKey, 'global']) {
          const lu = await lockedUntilIn(env, 'recovery_attempts', 'lookup_key', key);
          if (lu > now) {
            return json(
              { error: 'Too many wrong tries. Recovery is locked for a short while — try again later.', retryAfterSeconds: Math.ceil((lu - now) / 1000) },
              429
            );
          }
        }
        const row = await env.DB.prepare('SELECT access_code, recovery_hash, recovery_salt FROM profiles WHERE recovery_lookup = ?')
          .bind(lookup)
          .first();
        let ok = false;
        if (row && row.recovery_hash && row.recovery_salt) {
          const candidate = await hashPin(rawRecovery, unb64(row.recovery_salt));
          ok = timingSafeEqual(candidate, unb64(row.recovery_hash));
        }
        if (!ok) {
          let lockedUntil = 0;
          lockedUntil = Math.max(lockedUntil, await recordFailureIn(env, 'recovery_attempts', 'lookup_key', lookup));
          lockedUntil = Math.max(lockedUntil, await recordFailureIn(env, 'recovery_attempts', 'lookup_key', ipKey));
          // Global bucket: source addresses can rotate, so a shared counter is
          // what actually stops a guessing run. 20 failures in 15 minutes locks
          // recovery (only recovery — normal unlock is unaffected) for 15 minutes.
          lockedUntil = Math.max(lockedUntil, await recordFailureIn(env, 'recovery_attempts', 'lookup_key', 'global', 20));
          if (lockedUntil > now) {
            return json(
              { error: 'Too many wrong tries. Recovery is locked for a short while — try again later.', retryAfterSeconds: Math.ceil((lockedUntil - now) / 1000) },
              429
            );
          }
          return json({ error: 'Recovery code not recognized.' }, 401);
        }
        const accessCode = row.access_code;
        // Rotate the recovery code: the used one dies here.
        const newRecoveryCode = generateRecoveryCode();
        const newRaw = newRecoveryCode.replace(/-/g, '');
        const newSalt = randomBytes(16);
        const newHash = await hashPin(newRaw, newSalt);
        const newLookup = await sha256Hex(newRaw);
        await env.DB.prepare('UPDATE profiles SET recovery_lookup = ?, recovery_hash = ?, recovery_salt = ? WHERE access_code = ?')
          .bind(newLookup, b64(newHash), b64(newSalt), accessCode)
          .run();
        // Kill every existing session and clear lockouts — recovery is a fresh start.
        await env.DB.prepare('DELETE FROM sessions WHERE access_code = ?').bind(accessCode).run();
        await env.DB.prepare('DELETE FROM unlock_attempts WHERE access_code = ?').bind(accessCode).run();
        await env.DB.prepare('DELETE FROM recovery_attempts WHERE lookup_key = ?').bind(lookup).run();
        const session = await createSession(env, accessCode, true);
        return json({
          accessCode,
          recoveryCode: newRecoveryCode,
          token: session.token,
          expiresAt: session.expiresAt,
          mustResetPin: true,
        });
      }

      // ---- Authenticated profile routes ------------------------------
      if (path === '/profiles/me' && (req.method === 'GET' || req.method === 'PUT')) {
        const info = await sessionInfo(env, req);
        if (!info) return json({ error: 'Session expired or not unlocked. Unlock your profile again.' }, 401);
        if (req.method === 'GET') {
          const row = await env.DB.prepare('SELECT profile_json, updated_at FROM profiles WHERE access_code = ?')
            .bind(info.accessCode)
            .first();
          if (!row) return json({ error: 'Profile not found.' }, 404);
          return json({
            accessCode: info.accessCode,
            profile: JSON.parse(row.profile_json || '{}'),
            updatedAt: row.updated_at,
            mustResetPin: info.mustResetPin,
          });
        }
        if (info.mustResetPin) {
          return json({ error: 'Set a new PIN first, then you can save.', mustResetPin: true }, 403);
        }
        const body = await req.json().catch(() => null);
        if (!body || !validProfile(body.profile)) {
          return json({ error: 'Profile data is missing or too large.' }, 400);
        }
        const nowIso = new Date().toISOString();
        await env.DB.prepare('UPDATE profiles SET profile_json = ?, updated_at = ? WHERE access_code = ?')
          .bind(JSON.stringify(body.profile), nowIso, info.accessCode)
          .run();
        return json({ ok: true, updatedAt: nowIso });
      }

      // ---- Set a new PIN (required after recovery) -------------------
      if (path === '/profiles/me/pin' && req.method === 'POST') {
        const info = await sessionInfo(env, req);
        if (!info) return json({ error: 'Session expired or not unlocked. Unlock your profile again.' }, 401);
        const body = await req.json().catch(() => null);
        if (!body || !validPin(body.pin)) {
          return json({ error: 'A PIN of 4 to 6 digits is required.' }, 400);
        }
        const salt = randomBytes(16);
        const pinHash = await hashPin(body.pin, salt);
        await env.DB.prepare('UPDATE profiles SET pin_hash = ?, pin_salt = ? WHERE access_code = ?')
          .bind(b64(pinHash), b64(salt), info.accessCode)
          .run();
        await env.DB.prepare('UPDATE sessions SET must_reset_pin = 0 WHERE token_hash = ?')
          .bind(info.tokenHash)
          .run();
        return json({ ok: true });
      }

      if (path === '/profiles/me/session' && req.method === 'DELETE') {
        const auth = req.headers.get('Authorization') || '';
        const match = auth.match(/^Bearer\s+(.+)$/i);
        if (match) {
          const tokenHash = await sha256Hex(match[1].trim());
          await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
        }
        return json({ ok: true });
      }

      return json({ error: 'Not found.' }, 404);
    } catch (e) {
      console.error('rrr-profiles-api error:', e);
      return json({ error: 'Something went wrong on the server. Please try again.' }, 500);
    }
  },
};
