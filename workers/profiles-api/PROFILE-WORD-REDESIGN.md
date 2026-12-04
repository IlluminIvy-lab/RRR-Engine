# Profile access redesign — the username (Worker v3, decided Dec 4, 2026)

This document replaces PROFILE-WORD-REDESIGN.md. It is the updated
copy, ready to take that file's place at
`workers/profiles-api/PROFILE-WORD-REDESIGN.md` in the RRR-Engine
repo (rename in the repo optional; content is what matters).

## Decision record

- Dec 4, 2026: Ivy approved the model below and ruled on the framing:
  **"Frame as username."** Every word a person sees says "username."
  The internal database column keeps the design name `word_lookup`;
  no user-facing text uses "profile word."
- Review destination and access-model context: Case 001 self-run,
  Dec 4, 2026 (see the "Why" section, unchanged from the v3 design).

## Why

Case 001 (Ivy's first self-run, Dec 4, 2026): profile creation handed
the user three secrets — a server-generated access code
(XXXX-XXXX-XXXX), a 20-character recovery code, and a self-chosen PIN.
Ivy's ruling: nobody will ever remember the generated codes; the model
"serves no good or useful purpose" as the thing standing between a
person and their own work. Her question — why can't a person just
create a username and choose a PIN — is the model below.

## What shipped in the Engine client already (no Worker change)

- The PIN is now presented as the one secret to remember. On a device
  that has opened the profile before, the key is already stored and
  the PIN alone unlocks (this was true in the code; the copy now says
  so, first and plainly).
- The access code is renamed in the UI to **profile key**, framed as a
  backup needed only on a new device; the recovery code is framed as
  a backup for a forgotten PIN only. The "write them down now or lose
  everything" framing is gone; the real limit (PIN + recovery both
  lost = profile cannot be opened) is still stated, once, in order.

## The v3 model (approved)

- At creation the user picks: a PIN (unchanged, 4–6 digits, PBKDF2
  hash as today) **and a username** — words they choose (e.g. a
  childhood street + a color). Minimum: two words or 10 characters,
  normalized (lowercase, trimmed, single spaces). Letters, numbers,
  spaces, hyphens, underscores, apostrophes; 64 characters at most.
- Lookup key = SHA-256 of the normalized username, stored in the
  `word_lookup` column (hash only — the username itself is never
  stored). A UNIQUE index on `word_lookup` makes a username belong
  to one profile only. Creation checks first and answers a taken
  username calmly — "That username is already taken — pick another" —
  revealing nothing about the profile that holds it.
- The profile row keeps its existing access-code primary key, and the
  generated code is still issued as the backup **profile key**.
  Unlock accepts **either** the username or the generated key, plus
  the PIN. Existing profiles keep working untouched; a username can
  be added to (or changed on) an existing profile after unlock
  (`POST /profiles/me/username`).
- Brute-force posture: the existing per-key failure counting and
  15-minute lockout apply to the username lookup exactly as to the
  key (failures are counted against the username's lookup hash). A
  user-chosen username is weaker than a random code — that is the
  accepted tradeoff, and it is why the username never works without
  the PIN, why lockout stays, and why the UI says "pick a username
  only you would pick; never your name, a birthday, or your release
  date."
- Recovery flow (v2) is unchanged and still rotates.
- `GET /health` on v3 returns `version: 3` and
  `usernameUnlock: true`. The Engine client offers username UI only
  when it sees that flag, so the client is safe to ship before the
  Worker: against v2 nothing about the current flow changes. If the
  Worker is live before the D1 migration runs, username routes
  answer a calm "not turned on yet" (503, `usernameUnavailable`)
  instead of failing.

## Deployment — what remains, and whose hands

Code status (Dec 4, 2026): Worker v3 written
(`worker-v3.js`, ready to upload); Engine client written as an
apply-ready patch to `src/components/ProfileSyncPanel.tsx`. Neither
is deployed yet.

Ivy's steps, in order (Cloudflare dashboard, her account):

1. **D1 migration first.** Workers & Pages → D1 → database
   `rrr-profiles` → Console. Run both lines, in order:
   `ALTER TABLE profiles ADD COLUMN word_lookup TEXT;`
   then
   `CREATE UNIQUE INDEX idx_profiles_word_lookup ON profiles (word_lookup);`
   (Existing profiles get NULL = "no username yet"; a SQLite UNIQUE
   index allows any number of NULLs, so nothing existing is affected.)
2. **Upload the Worker.** Workers & Pages → `rrr-profiles-api` →
   Edit code → replace the code with `worker-v3.js` → Deploy. Keep
   the D1 binding named `DB` pointing at `rrr-profiles` (metadata:
   main_module `worker.js`, compatibility_date 2025-06-01), and
   confirm the workers.dev subdomain stays enabled.
3. **Check the flag.** Open
   https://rrr-profiles-api.shawantonio.workers.dev/health — it
   should answer with `usernameUnlock: true`. At that moment the
   already-shipped Engine client starts offering usernames on its
   own; no second deploy is needed.

The Engine client ships through the normal repo → Render pipeline
and is safe at every point in that order: before step 1, between
steps, and after step 3.
