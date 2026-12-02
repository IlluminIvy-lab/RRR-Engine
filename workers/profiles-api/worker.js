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
// - Recovery (v1, Ivy's decision still pending): there is NO self-serve
//   recovery. A lost access code or PIN means the profile cannot be
//   opened by the user. The data stays in the database, so an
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

function normalizeAccessCode(input) {
  const raw = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (raw.length !== 12) return null;
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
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

async function createSession(env, accessCode) {
  const token = bytesToHex(randomBytes(32));
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, access_code, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, accessCode, now + SESSION_TTL_MS, now)
    .run();
  return { token, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

async function sessionAccessCode(env, req) {
  const auth = req.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const tokenHash = await sha256Hex(match[1].trim());
  const row = await env.DB.prepare('SELECT access_code, expires_at FROM sessions WHERE token_hash = ?')
    .bind(tokenHash)
    .first();
  if (!row || row.expires_at <= Date.now()) return null;
  return row.access_code;
}

async function recordFailure(env, accessCodeKey) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT fail_count, window_start, locked_until FROM unlock_attempts WHERE access_code = ?')
    .bind(accessCodeKey)
    .first();
  if (row && row.locked_until > now) return row.locked_until;
  let count = 1;
  let windowStart = now;
  if (row && now - row.window_start < FAIL_WINDOW_MS) {
    count = row.fail_count + 1;
    windowStart = row.window_start;
  }
  let lockedUntil = 0;
  if (count >= MAX_FAILS) {
    lockedUntil = now + LOCKOUT_MS;
    count = 0;
    windowStart = now;
  }
  await env.DB.prepare(
    'INSERT INTO unlock_attempts (access_code, fail_count, window_start, locked_until) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(access_code) DO UPDATE SET fail_count = excluded.fail_count, window_start = excluded.window_start, locked_until = excluded.locked_until'
  )
    .bind(accessCodeKey, count, windowStart, lockedUntil)
    .run();
  return lockedUntil;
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
        const nowIso = new Date().toISOString();
        let accessCode = null;
        for (let attempt = 0; attempt < 5 && !accessCode; attempt++) {
          const candidate = generateAccessCode();
          try {
            await env.DB.prepare(
              'INSERT INTO profiles (access_code, pin_hash, pin_salt, profile_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
            )
              .bind(candidate, b64(pinHash), b64(salt), JSON.stringify(profile), nowIso, nowIso)
              .run();
            accessCode = candidate;
          } catch (e) {
            if (!String(e).includes('UNIQUE')) throw e;
          }
        }
        if (!accessCode) return json({ error: 'Could not create a profile. Please try again.' }, 500);
        const session = await createSession(env, accessCode);
        return json({ accessCode, token: session.token, expiresAt: session.expiresAt }, 201);
      }

      // ---- Unlock an existing profile -------------------------------
      if (path === '/profiles/unlock' && req.method === 'POST') {
        const body = await req.json().catch(() => null);
        const accessCode = body ? normalizeAccessCode(body.accessCode) : null;
        if (!accessCode || !body || !validPin(body.pin)) {
          return json({ error: 'Access code or PIN not recognized.' }, 401);
        }
        const now = Date.now();
        const attempts = await env.DB.prepare('SELECT locked_until FROM unlock_attempts WHERE access_code = ?')
          .bind(accessCode)
          .first();
        if (attempts && attempts.locked_until > now) {
          return json(
            { error: 'Too many wrong tries. This profile is locked for a short while — try again later.', retryAfterSeconds: Math.ceil((attempts.locked_until - now) / 1000) },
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
          const lockedUntil = await recordFailure(env, accessCode);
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

      // ---- Authenticated profile routes ------------------------------
      if (path === '/profiles/me' && (req.method === 'GET' || req.method === 'PUT')) {
        const accessCode = await sessionAccessCode(env, req);
        if (!accessCode) return json({ error: 'Session expired or not unlocked. Unlock your profile again.' }, 401);
        if (req.method === 'GET') {
          const row = await env.DB.prepare('SELECT profile_json, updated_at FROM profiles WHERE access_code = ?')
            .bind(accessCode)
            .first();
          if (!row) return json({ error: 'Profile not found.' }, 404);
          return json({ accessCode, profile: JSON.parse(row.profile_json || '{}'), updatedAt: row.updated_at });
        }
        const body = await req.json().catch(() => null);
        if (!body || !validProfile(body.profile)) {
          return json({ error: 'Profile data is missing or too large.' }, 400);
        }
        const nowIso = new Date().toISOString();
        await env.DB.prepare('UPDATE profiles SET profile_json = ?, updated_at = ? WHERE access_code = ?')
          .bind(JSON.stringify(body.profile), nowIso, accessCode)
          .run();
        return json({ ok: true, updatedAt: nowIso });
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
