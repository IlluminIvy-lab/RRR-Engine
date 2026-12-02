# RRR Profiles API (Cloudflare Worker + D1)

Cross-device saved profiles for the RRR Engine, built Dec 2, 2026
(spec §5 contents; §6 sealed model superseded by the Dec 2 addendum —
profiles are server-side and reachable across devices).

- **Worker:** `rrr-profiles-api` at
  https://rrr-profiles-api.shawantonio.workers.dev
- **Database:** Cloudflare D1 `rrr-profiles`
  (uuid 23c3009f-22b9-4911-9c28-14fee92ac4a8) in Ivy's Cloudflare
  account. D1 was chosen because it is a real persistent database on
  the free tier; Render's filesystem is ephemeral and would wipe
  file-based storage on every restart/redeploy.
- **Tables:** `profiles` (access_code PK, PBKDF2 pin hash + salt,
  profile_json, timestamps), `sessions` (token hash PK, access_code,
  expiry), `unlock_attempts` (per-code failure count + lockout).

## Access model

- No email, no account, no OAuth. Create returns a server-generated
  access code (XXXX-XXXX-XXXX); the user adds a 4–6 digit PIN.
- PINs are stored only as PBKDF2-SHA256 hashes (100,000 iterations —
  the WebCrypto-on-Workers ceiling — with a per-profile random salt).
- Unlock returns a random 32-byte session token, 12-hour expiry; only
  its SHA-256 hash is stored server-side.
- 5 failed unlocks in 15 minutes locks the code for 15 minutes.
- **Recovery (v1): none self-serve.** A lost code or PIN cannot open
  the profile. Data remains in D1, so an operator-assisted reset is
  possible later if Ivy decides to allow one. Awaiting her decision
  before any real participant data is stored.

## Endpoints

- `GET /health`
- `POST /profiles` `{pin, profile}` → `{accessCode, token, expiresAt}`
- `POST /profiles/unlock` `{accessCode, pin}` → `{accessCode, token, expiresAt}`
- `GET /profiles/me` (Bearer token) → `{accessCode, profile, updatedAt}`
- `PUT /profiles/me` (Bearer token) `{profile}` → `{ok, updatedAt}`
- `DELETE /profiles/me/session` (Bearer token) → `{ok}`

## Redeploy

Upload `worker.js` with a D1 binding named `DB` pointing at the
database above (metadata: main_module `worker.js`, compatibility_date
2025-06-01), then confirm the workers.dev subdomain stays enabled.
The Engine client (`src/components/ProfileSyncPanel.tsx`) calls this
API directly; no Render env vars are involved.
